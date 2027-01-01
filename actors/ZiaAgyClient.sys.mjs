/* Process-global multi-provider AI CLI client for Zia Chat.
 *
 * Supported providers:
 *   - antigravity: `agy acp --sandbox` (ACP JSON-RPC over stdio)
 *   - opencode:    `opencode acp --cwd <sandbox>` (ACP JSON-RPC over stdio)
 *   - claude:      `claude -p --output-format stream-json --verbose --include-partial-messages`
 *                  with `--disallowedTools Bash,Edit,Write,NotebookEdit` + `--resume`
 *   - codex:       `codex exec --json --sandbox read-only --skip-git-repo-check -C <sandbox>`
 *                  with `exec resume <threadId>`
 *
 * Sandboxing:
 *   - Every provider runs with `workdir` / `cwd` pinned to `<sandboxDir>`
 *     (default `<profile>/zia-chat-sandbox`).
 *   - ACP providers enforce a fail-closed `session/request_permission` gate
 *     blocking terminal execution and any file access outside `<sandboxDir>`.
 *   - Claude Code blocks shell/write tools via `--disallowedTools`.
 *   - Codex runs in built-in `--sandbox read-only`.
 */

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";
import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

const PREF_PROVIDER = "zia.chat.provider";
const PREF_MODEL = "zia.chat.model";
const PREF_SANDBOX_DIR = "zia.chat.sandbox-dir";
const PREF_IDLE_MINUTES = "zia.chat.idle-shutdown-minutes";
const DEFAULT_IDLE_MINUTES = 12;
const WARM_SESSION_MAX_AGE_MS = 10 * 60 * 1000;
const PREF_AGY_PATH = "zia.chat.agy-path";
const PREF_CLAUDE_PATH = "zia.chat.claude-path";
const PREF_CODEX_PATH = "zia.chat.codex-path";
const PREF_OPENCODE_PATH = "zia.chat.opencode-path";

const VALID_PROVIDERS = new Set(["antigravity", "claude", "codex", "opencode"]);
const PROVIDER_META = {
  claude: {
    id: "claude",
    name: "Claude Code",
    prefPath: PREF_CLAUDE_PATH,
    installHint: "irm https://claude.ai/install.ps1 | iex",
  },
  codex: {
    id: "codex",
    name: "Codex",
    prefPath: PREF_CODEX_PATH,
    installHint: "npm i -g @openai/codex",
  },
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    prefPath: PREF_AGY_PATH,
    installHint: "irm https://antigravity.google/cli/install.ps1 | iex",
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    prefPath: PREF_OPENCODE_PATH,
    installHint: "npm i -g opencode-ai",
  },
};

const IS_WIN = Services.appinfo.OS === "WINNT";
const PATH_SEP = IS_WIN ? "\\" : "/";

const WRITE_KINDS = new Set(["edit", "delete", "move"]);
const READ_KINDS = new Set(["read", "search"]);
const PASSIVE_KINDS = new Set(["think", "fetch"]);
const PATH_KEYS = [
  "path",
  "filePath",
  "filepath",
  "file_path",
  "targetFile",
  "TargetFile",
  "Path",
  "AbsolutePath",
  "absolutePath",
  "DirectoryPath",
  "directoryPath",
  "SearchPath",
  "searchPath",
  "destination",
  "dest",
  "source",
  "src",
  "cwd",
  "Cwd",
  "dir",
  "directory",
  "uri",
];

function trimTrailingSeps(p) {
  let out = p;
  while (out.length > 1 && (out.endsWith("\\") || out.endsWith("/"))) {
    if (IS_WIN && /^[A-Za-z]:\\$/.test(out)) {
      break;
    }
    out = out.slice(0, -1);
  }
  return out;
}

function normalizeLexicalPath(rawPath, baseDir) {
  if (typeof rawPath !== "string") {
    return null;
  }
  let p = rawPath.trim();
  if (!p) {
    return null;
  }
  if (p.startsWith("file://")) {
    try {
      const uri = Services.io.newURI(p);
      if (uri instanceof Ci.nsIFileURL) {
        p = uri.file.path;
      }
    } catch {
      return null;
    }
  }

  if (IS_WIN) {
    p = p.replace(/\//g, "\\");
    if (p.startsWith("\\\\")) {
      return null;
    }
    const isAbs = /^[A-Za-z]:\\/.test(p);
    if (!isAbs) {
      if (/^[A-Za-z]:/.test(p)) {
        return null;
      }
      if (!baseDir) {
        return null;
      }
      p = `${trimTrailingSeps(baseDir.replace(/\//g, "\\"))}\\${p.replace(/^\\+/, "")}`;
    }
    const drive = p.slice(0, 2).toLowerCase();
    const rest = p.slice(2).split("\\");
    const stack = [];
    for (const seg of rest) {
      if (!seg || seg === ".") {
        continue;
      }
      if (seg === "..") {
        if (!stack.length) {
          return null;
        }
        stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return `${drive}\\${stack.join("\\")}`;
  }

  if (!p.startsWith("/")) {
    if (!baseDir) {
      return null;
    }
    p = `${trimTrailingSeps(baseDir)}/${p}`;
  }
  const stack = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") {
      continue;
    }
    if (seg === "..") {
      if (!stack.length) {
        return null;
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return `/${stack.join("/")}`;
}

function resolveRealAncestor(pathStr) {
  let current = pathStr;
  const tail = [];
  for (let depth = 0; depth < 64; depth++) {
    try {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(current);
      if (f.exists()) {
        let resolved = f.path;
        try {
          if (f.isSymlink()) {
            resolved = f.target;
          }
        } catch {}
        const joined = tail.length ? `${trimTrailingSeps(resolved)}${PATH_SEP}${tail.reverse().join(PATH_SEP)}` : resolved;
        return normalizeLexicalPath(joined, null);
      }
    } catch {
      return null;
    }
    const idx = current.lastIndexOf(PATH_SEP);
    if (idx <= (IS_WIN ? 2 : 0)) {
      break;
    }
    tail.push(current.slice(idx + 1));
    current = current.slice(0, idx);
  }
  return normalizeLexicalPath(pathStr, null);
}

export function isPathInsideSandbox(rawPath, sandboxDir) {
  const normRoot = normalizeLexicalPath(sandboxDir, null);
  const normTarget = normalizeLexicalPath(rawPath, sandboxDir);
  if (!normRoot || !normTarget) {
    return false;
  }
  const realRoot = resolveRealAncestor(sandboxDir) || normRoot;
  const realTarget = resolveRealAncestor(normTarget) || normTarget;

  const cmp = (a, b) => {
    const la = IS_WIN ? a.toLowerCase() : a;
    const lb = IS_WIN ? b.toLowerCase() : b;
    const r = trimTrailingSeps(lb);
    const t = trimTrailingSeps(la);
    return t === r || t.startsWith(r + (r.endsWith(PATH_SEP) ? "" : PATH_SEP));
  };

  return cmp(normTarget, normRoot) && cmp(realTarget, realRoot);
}

function extractPathsFromToolCall(toolCall) {
  const paths = [];
  const add = (val) => {
    if (typeof val === "string" && val.trim()) {
      paths.push(val.trim());
    }
  };
  if (Array.isArray(toolCall?.locations)) {
    for (const loc of toolCall.locations) {
      add(loc?.path);
      add(loc?.uri);
    }
  }
  const visit = (obj, depth = 0) => {
    if (!obj || typeof obj !== "object" || depth > 4) {
      return;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) {
        visit(item, depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (PATH_KEYS.includes(k) && typeof v === "string") {
        add(v);
      } else if (v && typeof v === "object") {
        visit(v, depth + 1);
      }
    }
  };
  visit(toolCall?.rawInput);
  return [...new Set(paths)];
}

function pickPermissionOption(options, preferredKinds) {
  if (!Array.isArray(options) || !options.length) {
    return null;
  }
  for (const kind of preferredKinds) {
    const match = options.find((opt) => opt?.kind === kind && opt?.optionId);
    if (match) {
      return match.optionId;
    }
  }
  return null;
}

export function evaluateSandboxPermission(toolCall, sandboxDir) {
  const kind = String(toolCall?.kind || "").toLowerCase();
  const title = String(toolCall?.title || "");

  if (kind === "execute" || /\b(run_command|shell|bash|powershell|terminal|exec)\b/i.test(title)) {
    return { allowed: false, reason: "Terminal execution is disabled in sandboxed Zia Chat." };
  }

  if (PASSIVE_KINDS.has(kind)) {
    return { allowed: true, reason: "read-only" };
  }

  const paths = extractPathsFromToolCall(toolCall);
  const looksLikeWrite =
    WRITE_KINDS.has(kind) ||
    /\b(write|edit|delete|remove|mkdir|move|rename|create|replace|patch|save)\b/i.test(title);

  if (looksLikeWrite) {
    if (!paths.length) {
      return { allowed: false, reason: "Blocked write with unverified target path." };
    }
    for (const p of paths) {
      if (!isPathInsideSandbox(p, sandboxDir)) {
        return { allowed: false, reason: `Blocked write outside sandbox folder (${p}).` };
      }
    }
    return { allowed: true, reason: "inside-sandbox" };
  }

  if (READ_KINDS.has(kind)) {
    if (!paths.length) {
      return { allowed: true, reason: "read-no-path" };
    }
    for (const p of paths) {
      if (!isPathInsideSandbox(p, sandboxDir)) {
        return { allowed: false, reason: `Blocked read outside sandbox folder (${p}).` };
      }
    }
    return { allowed: true, reason: "read-inside-sandbox" };
  }

  return { allowed: false, reason: `Blocked unverified tool action (${kind || title || "unknown"}).` };
}

function decodeBase64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function extForMime(mime) {
  const m = String(mime || "").toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("gif")) return "gif";
  return "png";
}

class ZiaAgyClientImpl {
  constructor() {
    // Persistent ACP process state (shared for antigravity / opencode, restarted on provider or sandbox switch)
    this._proc = null;
    this._procProvider = "";
    this._procSandboxDir = "";
    this._startPromise = null;
    this._initialized = false;
    this._initResult = null;
    this._nextId = 1;
    this._pending = new Map(); // rpcId -> { resolve, reject, method }
    this._sessionListeners = new Map(); // sessionId -> Set<fn>
    this._stderrLines = [];
    this._warmSession = null; // { sessionId, provider, sandboxDir, model, createdAt, raw }
    this._warmPromise = null;
    this._activePrompts = 0;
    this._idleTimer = null;
    this._modelsCache = new Map(); // providerId -> { models, fetchedAt }
    this._modelsPending = new Map(); // providerId -> Promise

    // Per-session metadata for non-ACP CLI providers (claude / codex)
    this._cliSessions = new Map(); // sessionId -> { provider, externalId, activeProc, cancelled }
    this._cliSeq = 1;

    this._quitObserver = null;
    this._registerQuitObserver();
  }

  _registerQuitObserver() {
    if (this._quitObserver) {
      return;
    }
    this._quitObserver = {
      observe: () => {
        this.shutdown();
      },
    };
    try {
      Services.obs.addObserver(this._quitObserver, "quit-application");
    } catch {}
  }

  getConfiguredProvider() {
    const raw = Services.prefs.getStringPref(PREF_PROVIDER, "").trim().toLowerCase();
    return VALID_PROVIDERS.has(raw) ? raw : "";
  }

  getActiveProvider() {
    return this.getConfiguredProvider() || "antigravity";
  }

  getModel() {
    return Services.prefs.getStringPref(PREF_MODEL, "").trim();
  }

  async setProvider(providerId) {
    const clean = String(providerId || "").trim().toLowerCase();
    if (!clean) {
      Services.prefs.setStringPref(PREF_PROVIDER, "");
    } else if (VALID_PROVIDERS.has(clean)) {
      Services.prefs.setStringPref(PREF_PROVIDER, clean);
    } else {
      throw new Error(`Unsupported provider: ${providerId}`);
    }
    if (this._proc && this._procProvider !== clean) {
      await this.shutdown();
    }
    return this.getConfiguredProvider();
  }

  getDefaultSandboxDir() {
    const profD = Services.dirsvc.get("ProfD", Ci.nsIFile);
    profD.append("zia-chat-sandbox");
    return profD.path;
  }

  getSandboxDir() {
    const configured = Services.prefs.getStringPref(PREF_SANDBOX_DIR, "").trim();
    return configured || this.getDefaultSandboxDir();
  }

  async ensureSandboxDir() {
    const dir = this.getSandboxDir();
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    return dir;
  }

  async setSandboxDir(dirPath) {
    const clean = typeof dirPath === "string" ? trimTrailingSeps(dirPath.trim()) : "";
    if (!clean) {
      Services.prefs.clearUserPref(PREF_SANDBOX_DIR);
    } else {
      await IOUtils.makeDirectory(clean, { ignoreExisting: true });
      Services.prefs.setStringPref(PREF_SANDBOX_DIR, clean);
    }
    const nextDir = this.getSandboxDir();
    if (this._proc && this._procSandboxDir !== nextDir) {
      await this.shutdown();
    }
    return nextDir;
  }

  async findBinaryForProvider(providerId) {
    const id = VALID_PROVIDERS.has(providerId) ? providerId : "antigravity";
    const meta = PROVIDER_META[id];
    const custom = meta?.prefPath ? Services.prefs.getStringPref(meta.prefPath, "").trim() : "";
    if (custom && (await IOUtils.exists(custom))) {
      return custom;
    }

    const candidates = [];
    const localAppData = Services.env.get("LOCALAPPDATA") || "";
    const appData = Services.env.get("APPDATA") || "";
    const userProfile = Services.env.get("USERPROFILE") || "";
    const home = Services.env.get("HOME") || "";

    if (id === "antigravity") {
      if (IS_WIN) {
        if (localAppData) {
          candidates.push(`${localAppData}\\agy\\bin\\agy.exe`);
          candidates.push(`${localAppData}\\Programs\\agy\\agy.exe`);
        }
        if (userProfile) {
          candidates.push(`${userProfile}\\.agy\\bin\\agy.exe`);
          candidates.push(`${userProfile}\\.local\\bin\\agy.exe`);
        }
      } else {
        if (home) {
          candidates.push(`${home}/.local/bin/agy`, `${home}/.agy/bin/agy`);
        }
        candidates.push("/usr/local/bin/agy", "/opt/homebrew/bin/agy");
      }
    } else if (id === "claude") {
      if (IS_WIN) {
        if (userProfile) {
          candidates.push(`${userProfile}\\.local\\bin\\claude.exe`);
          candidates.push(`${userProfile}\\.claude\\local\\claude.exe`);
        }
        if (localAppData) {
          candidates.push(`${localAppData}\\Programs\\claude\\claude.exe`);
        }
        if (appData) {
          candidates.push(`${appData}\\npm\\claude.cmd`);
        }
      } else {
        if (home) {
          candidates.push(`${home}/.local/bin/claude`, `${home}/.claude/local/claude`);
        }
        candidates.push("/usr/local/bin/claude", "/opt/homebrew/bin/claude");
      }
    } else if (id === "codex") {
      if (IS_WIN) {
        if (localAppData) {
          candidates.push(`${localAppData}\\Programs\\OpenAI\\Codex\\bin\\codex.exe`);
        }
        if (userProfile) {
          candidates.push(`${userProfile}\\.local\\bin\\codex.exe`);
        }
        if (appData) {
          candidates.push(`${appData}\\npm\\codex.cmd`);
        }
      } else {
        if (home) {
          candidates.push(`${home}/.local/bin/codex`);
        }
        candidates.push("/usr/local/bin/codex", "/opt/homebrew/bin/codex");
      }
    } else if (id === "opencode") {
      if (IS_WIN) {
        if (appData) {
          candidates.push(`${appData}\\npm\\node_modules\\opencode-ai\\bin\\opencode.exe`);
          candidates.push(`${appData}\\npm\\opencode.cmd`);
        }
        if (userProfile) {
          candidates.push(`${userProfile}\\.opencode\\bin\\opencode.exe`);
          candidates.push(`${userProfile}\\.local\\bin\\opencode.exe`);
        }
      } else {
        if (home) {
          candidates.push(`${home}/.opencode/bin/opencode`, `${home}/.local/bin/opencode`);
        }
        candidates.push("/usr/local/bin/opencode", "/opt/homebrew/bin/opencode");
      }
    }

    for (const path of candidates) {
      try {
        if (await IOUtils.exists(path)) {
          return path;
        }
      } catch {}
    }

    const searchCmd = id === "antigravity" ? "agy" : id;
    try {
      const found = await Subprocess.pathSearch(searchCmd);
      if (found) {
        return found;
      }
    } catch {}

    return null;
  }

  async findAgyBinary() {
    return this.findBinaryForProvider("antigravity");
  }

  async detectProviders() {
    const ids = ["claude", "codex", "antigravity", "opencode"];
    const entries = await Promise.all(
      ids.map(async (id) => {
        const meta = PROVIDER_META[id];
        const path = await this.findBinaryForProvider(id);
        return {
          id,
          name: meta.name,
          found: !!path,
          path: path || "",
          installHint: meta.installHint,
        };
      })
    );
    return entries;
  }

  async getStatus() {
    const sandboxDir = this.getSandboxDir();
    const configuredProvider = this.getConfiguredProvider();
    const activeProvider = configuredProvider || "antigravity";
    const providers = await this.detectProviders();
    const activeEntry = providers.find((p) => p.id === activeProvider) || providers[0];
    const parts = sandboxDir.split(/[\\/]/).filter(Boolean);
    return {
      sandboxDir,
      sandboxName: parts[parts.length - 1] || sandboxDir,
      provider: configuredProvider,
      activeProvider,
      providerName: PROVIDER_META[activeProvider]?.name || activeProvider,
      model: this.getModel(),
      setupRequired: !configuredProvider,
      providers,
      agyFound: !!activeEntry?.found,
      agyPath: activeEntry?.path || "",
      connected: !!this._proc && this._initialized && this._procProvider === activeProvider,
      warmed: !!this._warmSession && this._warmSession.provider === activeProvider,
    };
  }

  _getIdleShutdownMs() {
    const mins = Services.prefs.getIntPref(PREF_IDLE_MINUTES, DEFAULT_IDLE_MINUTES);
    if (!Number.isFinite(mins) || mins <= 0) {
      return 0;
    }
    return Math.max(60 * 1000, mins * 60 * 1000);
  }

  _clearIdleTimer() {
    if (this._idleTimer !== null) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  _touchActivity() {
    this._clearIdleTimer();
    const idleMs = this._getIdleShutdownMs();
    if (!idleMs || !this._proc || this._activePrompts > 0) {
      return;
    }
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._activePrompts <= 0 && this._proc) {
        this.shutdownAcp();
      }
    }, idleMs);
  }

  _isWarmSessionValid(provider, sandboxDir, model) {
    const w = this._warmSession;
    if (!w || !this._proc || !this._initialized) {
      return false;
    }
    if (w.provider !== provider || w.sandboxDir !== sandboxDir || w.model !== model) {
      return false;
    }
    if (Date.now() - w.createdAt > WARM_SESSION_MAX_AGE_MS) {
      this._warmSession = null;
      return false;
    }
    return true;
  }

  async _createFreshAcpSession(provider, sandboxDir, model) {
    await this.ensureAcpStarted(provider);
    const res = await this._sendRequest("session/new", {
      cwd: sandboxDir,
      mcpServers: [],
    });
    const sessionId = res?.sessionId || res?.session_id;
    if (!sessionId) {
      throw new Error(`${PROVIDER_META[provider]?.name || "Agent"} did not return a sessionId.`);
    }
    this._cacheAcpModelsFromSession(provider, res);
    if (model) {
      try {
        await this._sendRequest("session/set_model", { sessionId, modelId: model });
      } catch {
        try {
          await this._sendRequest("session/set_config_option", {
            sessionId,
            configId: "model",
            value: model,
          });
        } catch {}
      }
    }
    this._touchActivity();
    return { sessionId, provider, raw: res };
  }

  // Lazy pre-warm on user intent (opening Chat, typing in composer / New Tab Ask):
  // never called at Zen startup so idle RAM stays 0 MB until the user engages Chat.
  async prewarmSession() {
    const provider = this.getConfiguredProvider();
    if (provider !== "antigravity" && provider !== "opencode") {
      return { ok: false, skipped: true };
    }
    const sandboxDir = await this.ensureSandboxDir();
    const model = this.getModel();
    if (this._isWarmSessionValid(provider, sandboxDir, model)) {
      this._touchActivity();
      return { ok: true, cached: true };
    }
    if (this._warmPromise) {
      return this._warmPromise;
    }
    this._warmPromise = (async () => {
      try {
        const created = await this._createFreshAcpSession(provider, sandboxDir, model);
        if (this._proc && this._initialized && this._procProvider === provider) {
          this._warmSession = {
            sessionId: created.sessionId,
            provider,
            sandboxDir,
            model,
            createdAt: Date.now(),
            raw: created.raw,
          };
          this._touchActivity();
        }
        return { ok: true, cached: false };
      } catch {
        return { ok: false };
      }
    })().finally(() => {
      this._warmPromise = null;
      this._touchActivity();
    });
    return this._warmPromise;
  }

  /* ---------- Automatic available-model detection across all 4 providers ---------- */
  _normalizeModelList(rawModels) {
    const out = [];
    const seen = new Set();
    for (const m of rawModels || []) {
      const value = typeof m === "string" ? m.trim() : String(m?.value || m?.id || m?.modelId || m?.slug || "").trim();
      if (!value || seen.has(value)) {
        continue;
      }
      seen.add(value);
      const rawLabel =
        typeof m === "object" && m
          ? String(m.label || m.display_name || m.name || "").trim()
          : "";
      const label = rawLabel && rawLabel !== value ? rawLabel : value;
      out.push({ value, label });
    }
    return out;
  }

  _extractAcpModels(res) {
    if (!res || typeof res !== "object") {
      return [];
    }
    const found = [];
    const avail = res.models?.availableModels;
    if (Array.isArray(avail)) {
      for (const m of avail) {
        if (!m || typeof m !== "object") continue;
        const id = String(m.modelId || m.id || m.value || "").trim();
        if (!id) continue;
        const name = String(m.name || m.displayName || "").trim();
        found.push({ value: id, label: name && name !== id ? name : id });
      }
    }
    if (!found.length && Array.isArray(res.configOptions)) {
      const modelOpt = res.configOptions.find(
        (opt) => opt && (opt.id === "model" || opt.category === "model") && Array.isArray(opt.options)
      );
      if (modelOpt) {
        for (const opt of modelOpt.options) {
          if (!opt || typeof opt !== "object") continue;
          const id = String(opt.value || opt.id || "").trim();
          if (!id) continue;
          const name = String(opt.name || opt.label || "").trim();
          found.push({ value: id, label: name && name !== id ? name : id });
        }
      }
    }
    return this._normalizeModelList(found);
  }

  _cacheAcpModelsFromSession(provider, res) {
    const models = this._extractAcpModels(res);
    if (models.length) {
      this._modelsCache.set(provider, { models, fetchedAt: Date.now() });
    }
  }

  async _runCommandCapture(binary, args, timeoutMs = 8000) {
    const sandboxDir = await this.ensureSandboxDir();
    const proc = await Subprocess.call({
      command: binary,
      arguments: args,
      workdir: sandboxDir,
      stderr: "pipe",
    });
    let killedByTimeout = false;
    const timer = setTimeout(() => {
      killedByTimeout = true;
      try {
        proc.kill(500);
      } catch {}
    }, timeoutMs);
    let stdout = "";
    let stderr = "";
    const readAll = async (pipe, onChunk) => {
      try {
        for (;;) {
          const chunk = await pipe.readString();
          if (!chunk) break;
          onChunk(chunk);
        }
      } catch {}
    };
    await Promise.all([
      readAll(proc.stdout, (c) => { stdout += c; }),
      readAll(proc.stderr, (c) => { stderr += c; }),
    ]);
    const res = await proc.wait().catch(() => ({ exitCode: -1 }));
    clearTimeout(timer);
    return { exitCode: killedByTimeout ? -1 : res?.exitCode ?? -1, stdout, stderr };
  }

  _homeDir() {
    return Services.env.get("USERPROFILE") || Services.env.get("HOME") || "";
  }

  async _detectCodexModels() {
    const home = this._homeDir();
    if (home) {
      const cachePath = PathUtils.join(home, ".codex", "models_cache.json");
      try {
        if (await IOUtils.exists(cachePath)) {
          const data = await IOUtils.readJSON(cachePath);
          const raw = Array.isArray(data?.models) ? data.models : Array.isArray(data) ? data : [];
          const visible = raw.filter((m) => m && (!m.visibility || m.visibility === "list"));
          const parsed = this._normalizeModelList(
            visible.map((m) => ({
              value: m.slug || m.id || "",
              label: m.display_name || m.name || m.slug || m.id || "",
            }))
          );
          if (parsed.length) {
            return parsed;
          }
        }
      } catch {}
    }
    return [];
  }

  async _detectClaudeModels() {
    const home = this._homeDir();
    const collected = [];
    if (home) {
      const catalogDir = PathUtils.join(home, ".claude", "cache", "model-catalog");
      try {
        if (await IOUtils.exists(catalogDir)) {
          const children = await IOUtils.getChildren(catalogDir);
          const jsonFiles = [];
          for (const filePath of children) {
            const name = PathUtils.filename(filePath);
            if (!name.endsWith("-cc.json") || name.endsWith(".headless-failed.json")) {
              continue;
            }
            try {
              const stat = await IOUtils.stat(filePath);
              jsonFiles.push({ filePath, mtime: stat?.lastModified || 0 });
            } catch {
              jsonFiles.push({ filePath, mtime: 0 });
            }
          }
          jsonFiles.sort((a, b) => b.mtime - a.mtime);
          for (const { filePath } of jsonFiles) {
            try {
              const data = await IOUtils.readJSON(filePath);
              const models = data?.catalog?.config?.models;
              if (!Array.isArray(models) || !models.length) continue;
              for (const m of models) {
                if (!m?.id || m.disabled) continue;
                const name = typeof m.name === "string" && m.name.trim() ? m.name.trim() : m.id;
                collected.push({
                  value: m.id,
                  label: name !== m.id ? `${name} (${m.id})` : m.id,
                });
              }
              if (collected.length) break;
            } catch {}
          }
        }
      } catch {}
    }
    // Always include Claude Code's built-in latest aliases as convenient fallbacks
    collected.push(
      { value: "sonnet", label: "Sonnet (latest alias)" },
      { value: "opus", label: "Opus (latest alias)" },
      { value: "haiku", label: "Haiku (latest alias)" }
    );
    return this._normalizeModelList(collected);
  }

  async _detectOpenCodeModels() {
    const binary = await this.findBinaryForProvider("opencode");
    if (!binary) {
      return [];
    }
    const { exitCode, stdout } = await this._runCommandCapture(binary, ["models"], 8000);
    if (exitCode !== 0 || !stdout) {
      return [];
    }
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("INFO") && !l.startsWith("WARN") && l.includes("/"));
    const builtIn = [];
    const others = [];
    for (const id of lines) {
      if (!/^[\w.:/@+-]{2,200}$/.test(id)) continue;
      const entry = { value: id, label: id };
      if (id.startsWith("opencode/")) {
        builtIn.push(entry);
      } else {
        others.push(entry);
      }
    }
    return this._normalizeModelList([...builtIn, ...others]);
  }

  async _detectAntigravityModels() {
    const binary = await this.findBinaryForProvider("antigravity");
    if (!binary) {
      return [];
    }
    const { exitCode, stdout } = await this._runCommandCapture(binary, ["models"], 8000);
    if (exitCode !== 0 || !stdout) {
      return [];
    }
    const trimmed = stdout.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
        const list = this._normalizeModelList(arr);
        if (list.length) return list;
      } catch {}
    }
    const out = [];
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (
        !line ||
        /^[-=─]+$/.test(line) ||
        /^(fetching|available models|error:|please sign in|usage:|model\b)/i.test(line)
      ) {
        continue;
      }
      const cleaned = line.replace(/^[*•\-→✓]\s*/, "").trim();
      // Match `<model-slug>  <Display Name>` (2+ spaces or tabs) first so suffixes like
      // `(High)` / `(Low)` / `(Carbon)` in Display Name are never mistaken for model IDs.
      const cols = cleaned.split(/\s{2,}|\t+/).map((s) => s.trim()).filter(Boolean);
      if (cols.length >= 2 && /^[\w.:/@+-]{2,120}$/.test(cols[0]) && /[-/.]/.test(cols[0])) {
        out.push({ value: cols[0], label: cols[1] });
        continue;
      }
      const singleCol = cleaned.match(/^([\w.:/@+-]*[-/.][\w.:/@+-]*)\s+(.+)$/);
      if (singleCol) {
        out.push({ value: singleCol[1], label: singleCol[2].trim() });
        continue;
      }
      const paren = cleaned.match(/^(.+?)\s*\(([\w.:/@+-]*[-/.][\w.:/@+-]*)\)\s*$/);
      if (paren) {
        out.push({ value: paren[2], label: paren[1].trim() });
        continue;
      }
      if (/^[\w.:/@+-]{2,120}$/.test(cleaned)) {
        out.push({ value: cleaned, label: cleaned });
      }
    }
    return this._normalizeModelList(out);
  }

  async listModels(providerId = "", { force = false } = {}) {
    const provider = VALID_PROVIDERS.has(String(providerId || "").trim().toLowerCase())
      ? String(providerId).trim().toLowerCase()
      : this.getConfiguredProvider();
    if (!provider) {
      return [];
    }
    const cached = this._modelsCache.get(provider);
    if (!force && cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000 && cached.models.length) {
      return cached.models;
    }
    if (this._modelsPending.has(provider)) {
      return this._modelsPending.get(provider);
    }
    const task = (async () => {
      let models = [];
      if (provider === "codex") {
        models = await this._detectCodexModels();
      } else if (provider === "claude") {
        models = await this._detectClaudeModels();
      } else if (provider === "opencode") {
        models = await this._detectOpenCodeModels();
      } else if (provider === "antigravity") {
        models = await this._detectAntigravityModels();
      }
      if (models.length) {
        this._modelsCache.set(provider, { models, fetchedAt: Date.now() });
      }
      return models;
    })()
      .catch(() => [])
      .finally(() => {
        this._modelsPending.delete(provider);
      });
    this._modelsPending.set(provider, task);
    return task;
  }

  /* ---------- ACP transport (Antigravity + OpenCode) ---------- */
  async ensureAcpStarted(providerId) {
    const sandboxDir = await this.ensureSandboxDir();
    if (
      this._proc &&
      this._initialized &&
      this._procProvider === providerId &&
      this._procSandboxDir === sandboxDir
    ) {
      return this._initResult;
    }
    if (this._startPromise) {
      return this._startPromise;
    }
    this._startPromise = this._startAcpInternal(providerId, sandboxDir).finally(() => {
      this._startPromise = null;
    });
    return this._startPromise;
  }

  async ensureStarted() {
    return this.ensureAcpStarted(this.getActiveProvider());
  }

  async _startAcpInternal(providerId, sandboxDir) {
    if (this._proc) {
      await this.shutdownAcp();
    }
    const binary = await this.findBinaryForProvider(providerId);
    if (!binary) {
      const meta = PROVIDER_META[providerId] || PROVIDER_META.antigravity;
      const err = new Error(
        `${meta.name} CLI was not found. Install it with: ${meta.installHint}`
      );
      err.code = "AGY_NOT_FOUND";
      throw err;
    }

    this._stderrLines = [];
    const args = providerId === "opencode" ? ["acp", "--cwd", sandboxDir] : ["acp", "--sandbox"];
    const proc = await Subprocess.call({
      command: binary,
      arguments: args,
      workdir: sandboxDir,
      stderr: "pipe",
    });

    this._proc = proc;
    this._procProvider = providerId;
    this._procSandboxDir = sandboxDir;
    this._initialized = false;

    this._pumpStdout(proc);
    this._pumpStderr(proc);
    proc.wait().then(
      (res) => this._onProcExit(proc, res),
      () => this._onProcExit(proc, { exitCode: -1 })
    );

    const initResult = await this._sendRequest("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "Zia", version: "1.0.0" },
      clientCapabilities: {},
    });
    this._initialized = true;
    this._initResult = initResult;
    this._touchActivity();
    return initResult;
  }

  async _pumpStdout(proc) {
    let buffer = "";
    try {
      while (this._proc === proc) {
        const chunk = await proc.stdout.readString();
        if (!chunk) {
          break;
        }
        buffer += chunk;
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, "").trim();
          buffer = buffer.slice(nl + 1);
          if (line) {
            this._handleLine(line);
          }
          nl = buffer.indexOf("\n");
        }
      }
      if (buffer.trim()) {
        this._handleLine(buffer.trim());
      }
    } catch {}
  }

  async _pumpStderr(proc) {
    let buffer = "";
    try {
      while (this._proc === proc) {
        const chunk = await proc.stderr.readString();
        if (!chunk) {
          break;
        }
        buffer += chunk;
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, "").trim();
          buffer = buffer.slice(nl + 1);
          if (line) {
            this._stderrLines.push(line);
            if (this._stderrLines.length > 30) {
              this._stderrLines.shift();
            }
          }
          nl = buffer.indexOf("\n");
        }
      }
    } catch {}
  }

  _onProcExit(proc, res) {
    if (this._proc !== proc) {
      return;
    }
    const label = PROVIDER_META[this._procProvider]?.name || "Agent";
    this._proc = null;
    this._procProvider = "";
    this._initialized = false;
    this._initResult = null;
    this._warmSession = null;
    this._clearIdleTimer();
    const tail = this._stderrLines.slice(-3).join(" | ");
    const err = new Error(
      `${label} process exited (code ${res?.exitCode ?? "?"})${tail ? `: ${tail}` : ""}`
    );
    err.code = "AGY_EXITED";
    for (const [, pending] of this._pending) {
      pending.reject(err);
    }
    this._pending.clear();
  }

  _writeJson(obj) {
    if (!this._proc) {
      throw new Error("Agent process is not running.");
    }
    return this._proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  _sendRequest(method, params) {
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject, method });
      try {
        Promise.resolve(this._writeJson({ jsonrpc: "2.0", id, method, params })).catch((err) => {
          if (this._pending.delete(id)) {
            reject(err);
          }
        });
      } catch (err) {
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  _sendNotification(method, params) {
    if (!this._proc) {
      return;
    }
    try {
      this._writeJson({ jsonrpc: "2.0", method, params });
    } catch {}
  }

  _handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this._pending.get(msg.id);
      if (!pending) {
        return;
      }
      this._pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message || `ACP error ${msg.error.code}`);
        err.rpcCode = msg.error.code;
        err.rpcData = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (msg.id !== undefined && typeof msg.method === "string") {
      this._handleServerRequest(msg);
      return;
    }

    if (msg.method === "session/update" && msg.params) {
      const sid = msg.params.sessionId || msg.params.session_id;
      const update = msg.params.update || msg.params;
      if (sid) {
        this._emitSessionEvent(sid, { type: "update", update });
      }
    }
  }

  _handleServerRequest(msg) {
    if (msg.method === "session/request_permission") {
      const params = msg.params || {};
      const sid = params.sessionId || params.session_id;
      const toolCall = params.toolCall || params.tool_call || {};
      const options = params.options || [];
      const verdict = evaluateSandboxPermission(toolCall, this._procSandboxDir || this.getSandboxDir());

      let result;
      if (verdict.allowed) {
        const optionId = pickPermissionOption(options, ["allow_once", "allow_always"]);
        result = optionId
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } };
      } else {
        const optionId = pickPermissionOption(options, ["reject_once", "reject_always"]);
        result = optionId
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } };
        if (sid) {
          this._emitSessionEvent(sid, { type: "sandbox_blocked", reason: verdict.reason });
        }
      }
      try {
        this._writeJson({ jsonrpc: "2.0", id: msg.id, result });
      } catch {}
      return;
    }

    try {
      this._writeJson({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not supported in sandboxed Zia Chat: ${msg.method}` },
      });
    } catch {}
  }

  _emitSessionEvent(sessionId, payload) {
    const listeners = this._sessionListeners.get(sessionId);
    if (!listeners) {
      return;
    }
    for (const fn of [...listeners]) {
      try {
        fn(payload);
      } catch {}
    }
  }

  subscribeSession(sessionId, listener) {
    if (!sessionId || typeof listener !== "function") {
      return () => {};
    }
    let set = this._sessionListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this._sessionListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) {
        this._sessionListeners.delete(sessionId);
      }
    };
  }

  async authenticate(methodId = "oauth-personal") {
    const provider = this.getActiveProvider();
    if (provider !== "antigravity" && provider !== "opencode") {
      return { ok: true };
    }
    await this.ensureAcpStarted(provider);
    return this._sendRequest("authenticate", { methodId });
  }

  /* ---------- Unified session lifecycle across all 4 providers ---------- */
  async createSession() {
    const provider = this.getActiveProvider();
    const sandboxDir = await this.ensureSandboxDir();

    if (provider === "claude" || provider === "codex") {
      const binary = await this.findBinaryForProvider(provider);
      if (!binary) {
        const meta = PROVIDER_META[provider];
        const err = new Error(`${meta.name} CLI was not found. Install it with: ${meta.installHint}`);
        err.code = "AGY_NOT_FOUND";
        throw err;
      }
      const sessionId = `${provider}-${Date.now().toString(36)}-${this._cliSeq++}`;
      this._cliSessions.set(sessionId, {
        provider,
        externalId: "",
        activeProc: null,
        cancelled: false,
      });
      return { sessionId, provider, raw: { sessionId } };
    }

    const model = this.getModel();
    if (!this._isWarmSessionValid(provider, sandboxDir, model) && this._warmPromise) {
      try {
        await this._warmPromise;
      } catch {}
    }
    if (this._isWarmSessionValid(provider, sandboxDir, model)) {
      const claimed = this._warmSession;
      this._warmSession = null;
      this._touchActivity();
      return { sessionId: claimed.sessionId, provider: claimed.provider, raw: claimed.raw };
    }
    return this._createFreshAcpSession(provider, sandboxDir, model);
  }

  async _writeSandboxTempImages(sandboxDir, imageBlocks) {
    if (!imageBlocks.length) {
      return [];
    }
    const dir = PathUtils.join(sandboxDir, ".zia-attachments");
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    const paths = [];
    for (let i = 0; i < imageBlocks.length; i++) {
      const img = imageBlocks[i];
      try {
        const ext = extForMime(img.mimeType);
        const filePath = PathUtils.join(dir, `img-${Date.now()}-${i}.${ext}`);
        await IOUtils.write(filePath, decodeBase64ToBytes(img.data));
        paths.push(filePath);
      } catch {}
    }
    return paths;
  }

  async _removeTempFiles(paths) {
    for (const p of paths || []) {
      try {
        await IOUtils.remove(p, { ignoreAbsent: true });
      } catch {}
    }
  }

  async _runClaudeTurn(sessionId, cliState, promptBlocks) {
    const sandboxDir = await this.ensureSandboxDir();
    const binary = await this.findBinaryForProvider("claude");
    if (!binary) {
      throw new Error(`Claude Code CLI was not found. Install it with: ${PROVIDER_META.claude.installHint}`);
    }

    const textParts = promptBlocks.filter((b) => b?.type === "text" && b.text).map((b) => b.text);
    const imageParts = promptBlocks.filter((b) => b?.type === "image" && b.data && b.mimeType);
    const fullText = textParts.join("\n\n");
    const useStreamInput = imageParts.length > 0;

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--disallowedTools",
      "Bash,Edit,Write,NotebookEdit",
    ];
    if (useStreamInput) {
      args.push("--input-format", "stream-json");
    }
    const model = this.getModel();
    if (model) {
      args.push("--model", model);
    }
    if (cliState.externalId) {
      args.push("--resume", cliState.externalId);
    }

    cliState.cancelled = false;
    const proc = await Subprocess.call({
      command: binary,
      arguments: args,
      workdir: sandboxDir,
      stderr: "pipe",
    });
    cliState.activeProc = proc;

    const stderrLines = [];
    const stderrPump = (async () => {
      let buf = "";
      try {
        for (;;) {
          const chunk = await proc.stderr.readString();
          if (!chunk) break;
          buf += chunk;
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              stderrLines.push(line);
              if (stderrLines.length > 20) stderrLines.shift();
            }
            nl = buf.indexOf("\n");
          }
        }
      } catch {}
    })();

    try {
      if (useStreamInput) {
        const content = [{ type: "text", text: fullText }];
        for (const im of imageParts) {
          content.push({
            type: "image",
            source: { type: "base64", media_type: im.mimeType, data: im.data },
          });
        }
        await proc.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
      } else {
        await proc.stdin.write(fullText);
      }
      await proc.stdin.close();
    } catch {}

    let streamedText = false;
    let streamedThought = false;
    let lastError = "";
    let buf = "";
    try {
      for (;;) {
        const chunk = await proc.stdout.readString();
        if (!chunk) break;
        buf += chunk;
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "").trim();
          buf = buf.slice(nl + 1);
          if (line) {
            try {
              const ev = JSON.parse(line);
              if (typeof ev.session_id === "string" && ev.session_id) {
                cliState.externalId = ev.session_id;
              }
              if (ev.type === "stream_event" && ev.event) {
                const inner = ev.event;
                if (inner.type === "content_block_delta" && inner.delta) {
                  if (inner.delta.type === "text_delta" && inner.delta.text) {
                    streamedText = true;
                    this._emitSessionEvent(sessionId, {
                      type: "update",
                      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: inner.delta.text } },
                    });
                  } else if (inner.delta.type === "thinking_delta" && inner.delta.thinking) {
                    streamedThought = true;
                    this._emitSessionEvent(sessionId, {
                      type: "update",
                      update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: inner.delta.thinking } },
                    });
                  }
                } else if (inner.type === "content_block_start" && inner.content_block?.type === "tool_use") {
                  const name = inner.content_block.name || "tool";
                  this._emitSessionEvent(sessionId, {
                    type: "update",
                    update: { sessionUpdate: "tool_call", title: `Using ${name}` },
                  });
                }
              } else if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
                for (const block of ev.message.content) {
                  if (!streamedThought && block?.type === "thinking" && block.thinking) {
                    this._emitSessionEvent(sessionId, {
                      type: "update",
                      update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: block.thinking } },
                    });
                  } else if (!streamedText && block?.type === "text" && block.text) {
                    streamedText = true;
                    this._emitSessionEvent(sessionId, {
                      type: "update",
                      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: block.text } },
                    });
                  }
                }
              } else if (ev.type === "result") {
                if (ev.is_error && typeof ev.result === "string") {
                  lastError = ev.result;
                } else if (!streamedText && typeof ev.result === "string" && ev.result) {
                  streamedText = true;
                  this._emitSessionEvent(sessionId, {
                    type: "update",
                    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: ev.result } },
                  });
                }
              }
            } catch {}
          }
          nl = buf.indexOf("\n");
        }
      }
    } catch {}

    const res = await proc.wait().catch(() => ({ exitCode: -1 }));
    await stderrPump;
    if (cliState.activeProc === proc) {
      cliState.activeProc = null;
    }
    if (cliState.cancelled) {
      return { stopReason: "cancelled" };
    }
    if (lastError) {
      throw new Error(lastError);
    }
    if (res?.exitCode && !streamedText) {
      const tail = stderrLines.slice(-3).join(" | ");
      throw new Error(`Claude Code exited (code ${res.exitCode})${tail ? `: ${tail}` : ""}`);
    }
    return { stopReason: "end_turn" };
  }

  async _runCodexTurn(sessionId, cliState, promptBlocks) {
    const sandboxDir = await this.ensureSandboxDir();
    const binary = await this.findBinaryForProvider("codex");
    if (!binary) {
      throw new Error(`Codex CLI was not found. Install it with: ${PROVIDER_META.codex.installHint}`);
    }

    const textParts = promptBlocks.filter((b) => b?.type === "text" && b.text).map((b) => b.text);
    const imageParts = promptBlocks.filter((b) => b?.type === "image" && b.data && b.mimeType);
    const fullText = textParts.join("\n\n");
    const tempImagePaths = await this._writeSandboxTempImages(sandboxDir, imageParts);

    const model = this.getModel();
    let args;
    if (cliState.externalId) {
      args = ["exec", "resume", "--json", "--skip-git-repo-check"];
      if (model) {
        args.push("-m", model);
      }
      for (const p of tempImagePaths) {
        args.push("-i", p);
      }
      args.push(cliState.externalId, "-");
    } else {
      args = ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "-C", sandboxDir];
      if (model) {
        args.push("-m", model);
      }
      for (const p of tempImagePaths) {
        args.push("-i", p);
      }
      args.push("-");
    }

    cliState.cancelled = false;
    let proc;
    try {
      proc = await Subprocess.call({
        command: binary,
        arguments: args,
        workdir: sandboxDir,
        stderr: "pipe",
      });
    } catch (err) {
      await this._removeTempFiles(tempImagePaths);
      throw err;
    }
    cliState.activeProc = proc;

    const stderrLines = [];
    const stderrPump = (async () => {
      let buf = "";
      try {
        for (;;) {
          const chunk = await proc.stderr.readString();
          if (!chunk) break;
          buf += chunk;
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              stderrLines.push(line);
              if (stderrLines.length > 20) stderrLines.shift();
            }
            nl = buf.indexOf("\n");
          }
        }
      } catch {}
    })();

    try {
      await proc.stdin.write(fullText);
      await proc.stdin.close();
    } catch {}

    let streamedText = "";
    let streamedThought = "";
    let lastError = "";
    let buf = "";
    const emitDelta = (kind, prev, next) => {
      if (!next || next === prev) return prev;
      const delta = next.startsWith(prev) ? next.slice(prev.length) : next;
      if (delta) {
        this._emitSessionEvent(sessionId, {
          type: "update",
          update: { sessionUpdate: kind, content: { type: "text", text: delta } },
        });
      }
      return next;
    };

    try {
      for (;;) {
        const chunk = await proc.stdout.readString();
        if (!chunk) break;
        buf += chunk;
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "").trim();
          buf = buf.slice(nl + 1);
          if (line) {
            try {
              const ev = JSON.parse(line);
              if (ev.type === "thread.started" && typeof ev.thread_id === "string") {
                cliState.externalId = ev.thread_id;
              } else if (
                (ev.type === "item.completed" || ev.type === "item.updated") &&
                ev.item
              ) {
                const item = ev.item;
                const itemType = String(item.type || "");
                const itemText =
                  typeof item.text === "string"
                    ? item.text
                    : Array.isArray(item.content)
                      ? item.content.map((c) => c?.text || "").join("")
                      : "";
                if (itemType === "agent_message" && itemText) {
                  streamedText = emitDelta("agent_message_chunk", streamedText, itemText);
                } else if (itemType === "reasoning" && itemText) {
                  streamedThought = emitDelta("agent_thought_chunk", streamedThought, itemText);
                } else if (itemType === "command_execution" && item.command) {
                  this._emitSessionEvent(sessionId, {
                    type: "update",
                    update: { sessionUpdate: "tool_call", title: String(item.command).slice(0, 140) },
                  });
                }
              } else if (ev.type === "error" || ev.type === "turn.failed") {
                lastError = ev.message || ev.error?.message || lastError || "Codex turn failed.";
              }
            } catch {}
          }
          nl = buf.indexOf("\n");
        }
      }
    } catch {}

    const res = await proc.wait().catch(() => ({ exitCode: -1 }));
    await stderrPump;
    await this._removeTempFiles(tempImagePaths);
    if (cliState.activeProc === proc) {
      cliState.activeProc = null;
    }
    if (cliState.cancelled) {
      return { stopReason: "cancelled" };
    }
    if (lastError && !streamedText) {
      throw new Error(lastError);
    }
    if (res?.exitCode && !streamedText) {
      const tail = stderrLines.slice(-3).join(" | ");
      throw new Error(`Codex exited (code ${res.exitCode})${tail ? `: ${tail}` : ""}`);
    }
    return { stopReason: "end_turn" };
  }

  async sendPrompt(sessionId, promptOrBlocks) {
    const prompt = Array.isArray(promptOrBlocks)
      ? promptOrBlocks
      : [{ type: "text", text: String(promptOrBlocks || "") }];

    const cliState = this._cliSessions.get(sessionId);
    if (cliState) {
      if (cliState.provider === "claude") {
        return this._runClaudeTurn(sessionId, cliState, prompt);
      }
      if (cliState.provider === "codex") {
        return this._runCodexTurn(sessionId, cliState, prompt);
      }
    }

    const provider = this.getActiveProvider();
    this._activePrompts += 1;
    this._clearIdleTimer();
    try {
      await this.ensureAcpStarted(provider);
      return await this._sendRequest("session/prompt", {
        sessionId,
        prompt,
      });
    } finally {
      this._activePrompts = Math.max(0, this._activePrompts - 1);
      this._touchActivity();
    }
  }

  cancelSession(sessionId) {
    if (!sessionId) {
      return;
    }
    const cliState = this._cliSessions.get(sessionId);
    if (cliState) {
      cliState.cancelled = true;
      if (cliState.activeProc) {
        try {
          cliState.activeProc.kill(500);
        } catch {}
      }
      return;
    }
    if (!this._proc) {
      return;
    }
    this._sendNotification("session/cancel", { sessionId });
  }

  async shutdownAcp() {
    this._clearIdleTimer();
    this._warmSession = null;
    this._warmPromise = null;
    const proc = this._proc;
    this._proc = null;
    this._procProvider = "";
    this._initialized = false;
    this._initResult = null;
    for (const [, pending] of this._pending) {
      pending.reject(new Error("Agent client shut down."));
    }
    this._pending.clear();
    if (proc) {
      try {
        await proc.stdin.close();
      } catch {}
      try {
        await proc.kill(1000);
      } catch {}
    }
  }

  async shutdown() {
    for (const [, st] of this._cliSessions) {
      st.cancelled = true;
      if (st.activeProc) {
        try {
          st.activeProc.kill(500);
        } catch {}
      }
    }
    this._cliSessions.clear();
    await this.shutdownAcp();
  }
}

export const ZiaAgyClient = new ZiaAgyClientImpl();
