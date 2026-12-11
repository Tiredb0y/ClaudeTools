"""Local pi discovery and explicit maintenance. Scanning never contacts the network.
Install uses the current official Windows installer; update uses pi's own CLI.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import urllib.request
from dataclasses import dataclass
from pathlib import Path

PACKAGE = "@earendil-works/pi-coding-agent"
KNOWN_PACKAGES = (PACKAGE, "@mariozechner/pi-coding-agent")
INSTALLER_URL = "https://pi.dev/install.ps1"
RELEASE_URL = "https://pi.dev/api/installer/releases/latest"
VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def json_file(path):
    try:
        if path.stat().st_size > 2 * 1024 * 1024:
            return {}
        value = json.loads(path.read_text(encoding="utf-8-sig"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


@dataclass
class Installation:
    installed: bool = False
    version: str = ""
    kind: str = "missing"
    launcher: str = ""
    node: str = ""
    prefix: str = ""
    package: str = PACKAGE
    detail: str = ""

    @property
    def ready(self):
        return self.installed and bool(self.node and self.launcher)


def node_path(hint=""):
    candidates = [hint, str(Path(os.environ.get("LOCALAPPDATA", "")) / "pi-node/current/node.exe"), shutil.which("node") or ""]
    return next((str(Path(p).resolve()) for p in candidates if p and Path(p).is_file()), "")


def discover(agent_dir, node_hint=""):
    """Inspect manifests and conventional npm shims only; no command or HTTP call."""
    agent = Path(agent_dir).resolve()
    node = node_path(node_hint)
    pi = shutil.which("pi.cmd") or shutil.which("pi")
    homes = [agent]
    if pi:
        homes.append(Path(pi).resolve().parent.parent)
    incomplete = False
    for home in dict.fromkeys(homes):
        install = home / "install"
        marker = json_file(install / "managed-install.json")
        if marker.get("kind") != "pi-managed-install" or marker.get("schemaVersion") != 1 or marker.get("layout") != "releases-v1":
            continue
        try:
            version = (install / "current-version").read_text(encoding="utf-8-sig").strip()
        except OSError:
            version = ""
        release = install / "releases" / version
        package = json_file(release / "node_modules" / PACKAGE / "package.json") if VERSION.fullmatch(version) else {}
        launcher = home / "bin/pi-launcher.js"
        cli = release / "node_modules" / PACKAGE / "dist/cli.js"
        if package.get("name") == PACKAGE and package.get("version") == version and cli.is_file() and launcher.is_file():
            return Installation(True, version, "managed", str(launcher), node, str(home), detail="نصب رسمی pi.dev")
        incomplete = True

    prefixes = []
    if pi:
        prefixes.extend([Path(pi).parent, Path(pi).parent.parent])
    if os.environ.get("APPDATA"):
        prefixes.append(Path(os.environ["APPDATA"]) / "npm")
    if node:
        prefixes.append(Path(node).parent)
    for prefix in dict.fromkeys(prefixes):
        for name in KNOWN_PACKAGES:
            package_dir = prefix / "node_modules" / name
            package = json_file(package_dir / "package.json")
            cli = package_dir / "dist/cli.js"
            version = str(package.get("version", ""))
            if package.get("name") == name and VERSION.fullmatch(version) and cli.is_file():
                return Installation(True, version, "npm", str(cli), node, str(prefix.resolve()), name, "نصب سراسری npm")
    if incomplete:
        return Installation(False, kind="incomplete", node=node, detail="فایل‌های نصب رسمی ناقص‌اند؛ با نصب خودکار بازسازی می‌شوند.")
    if pi:
        return Installation(False, kind="external", node=node, detail="فرمان pi در PATH پیدا شد، اما روش نصب آن شناسایی نشد: " + str(pi))
    return Installation(node=node, detail="pi روی مسیرهای بررسی‌شده نصب نیست.")


def version_key(value):
    match = VERSION.fullmatch(value)
    if not match:
        raise ValueError("شمارهٔ نسخه معتبر نیست.")
    prerelease = match[4]
    parts = tuple((0, int(p)) if p.isdigit() else (1, p) for p in prerelease.split(".")) if prerelease else ()
    return tuple(map(int, match.group(1, 2, 3))) + (0 if prerelease else 1, parts)


def parse_release(raw):
    metadata = json.loads(raw)
    if not isinstance(metadata, dict):
        raise ValueError("پاسخ نسخه از pi.dev معتبر نیست.")
    version = metadata.get("version", "")
    if metadata.get("schemaVersion") != 1 or not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("پاسخ نسخه از pi.dev معتبر نیست.")
    packages = metadata.get("packages")
    if not isinstance(packages, list) or not any(isinstance(p, dict) and p.get("name") == PACKAGE and p.get("version") == version for p in packages):
        raise ValueError("بستهٔ رسمی pi در اطلاعات نسخه وجود ندارد.")
    return version


def powershell():
    executable = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    if not executable.is_file():
        raise FileNotFoundError("Windows PowerShell پیدا نشد.")
    return str(executable)


# Parse the downloaded installer before dot-sourcing definitions. The official
# entry call is removed, then only documented default choices are automated.
# If its structure changes, stop instead of guessing and running a partial script.
INSTALL_WRAPPER = r'''param([Parameter(Mandatory=$true)][string]$SourcePath)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
if (($env:PI_CHATS_DIRECT -eq "1") -or ($env:NO_PROXY -eq "*")) {
  [Net.WebRequest]::DefaultWebProxy = New-Object Net.WebProxy
} elseif ($env:HTTPS_PROXY -or $env:HTTP_PROXY) {
  $proxyAddress = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { $env:HTTP_PROXY }
  $proxyUri = [Uri]$proxyAddress
  if ($proxyUri.Scheme -in @("http", "https")) {
    $proxy = New-Object Net.WebProxy $proxyUri
    if ($proxyUri.UserInfo) {
      $credentials = $proxyUri.UserInfo.Split(@(":"), 2, [StringSplitOptions]::None)
      $password = if ($credentials.Length -gt 1) { [Uri]::UnescapeDataString($credentials[1]) } else { "" }
      $proxy.Credentials = New-Object Net.NetworkCredential ([Uri]::UnescapeDataString($credentials[0])), $password
    }
    [Net.WebRequest]::DefaultWebProxy = $proxy
  }
}
$source = [IO.File]::ReadAllText($SourcePath, [Text.Encoding]::UTF8)
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) { throw "Official installer has parse errors." }
$last = $ast.EndBlock.Statements[-1]
if ($last.Extent.Text.Trim() -ne "Invoke-PiInstaller") { throw "Official installer structure changed. No installation was started." }
$functions = @($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]}, $true) | ForEach-Object { $_.Name })
foreach ($required in @("Invoke-PiInstaller", "Read-NodeNpmInstallChoice", "Read-GitBashInstallChoice", "Choose-PiAction", "Get-PiAgentDir", "Select-PiManagedInstallDir")) {
  if ($functions -notcontains $required) { throw "Official installer interface changed: $required" }
}
. ([scriptblock]::Create($source.Substring(0, $last.Extent.StartOffset)))
function Read-NodeNpmInstallChoice { return $true }
function Read-GitBashInstallChoice { return "portable" }
function Get-PiAgentDir { return $env:PI_CODING_AGENT_DIR }
function Select-PiManagedInstallDir { param([string]$ExistingPiPath) return (Join-Path $env:PI_CODING_AGENT_DIR "install") }
function Choose-PiAction {
  param([string]$ExistingPiPath)
  if ($ExistingPiPath) {
    $saved = $ErrorActionPreference
    try {
      $ErrorActionPreference = "Continue"
      & $ExistingPiPath --version *> $null
      if ($LASTEXITCODE -eq 0) {
        Write-Host "Pi is already installed. Nothing will be downloaded."
        return "none"
      }
    } finally { $ErrorActionPreference = $saved }
  }
  return "install"
}
function Write-PiNotOnPathMessage {
  $piBinDir = Get-PiBinDir
  if ($piBinDir) { Add-UserPathEntry $piBinDir -Prepend }
}
Invoke-PiInstaller
'''


class Cancelled(Exception):
    pass


class MaintenanceLock:
    def __init__(self, agent):
        key = hashlib.sha256(str(Path(agent).resolve()).casefold().encode()).hexdigest()[:20]
        self.path = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "PiChats" / ("maintenance-" + key + ".lock")
        self.file = None

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.file = self.path.open("a+b")
        if self.file.tell() == 0:
            self.file.write(b"0")
            self.file.flush()
        self.file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.file.close()
            self.file = None
            raise RuntimeError("یک عملیات مدیریت pi از پنجرهٔ دیگری در حال اجراست.")
        return self

    def __exit__(self, *args):
        if self.file:
            self.file.close()
            self.file = None


def remove_managed(agent_dir, session_dir, *, reset_profile=True):
    """Remove pi and reset its selected profile, retaining history/API material.
    A separately configured profile does not authorize resetting other profiles.
    All renames roll back if preparation fails, before deletion starts.
    """
    from uninstall_data import cleanup_targets, move_to_staging, preserve_config_credentials, remove_staging
    agent = Path(agent_dir).resolve()
    install = agent / "install"
    marker = json_file(install / "managed-install.json")
    if marker.get("kind") != "pi-managed-install" or marker.get("schemaVersion") != 1 or marker.get("layout") != "releases-v1":
        raise ValueError("مالکیت پوشهٔ نصب رسمی تأیید نشد؛ هیچ فایلی حذف نشد.")
    if install.is_symlink() or install.resolve() != install or getattr(install, "is_junction", lambda: False)():
        raise ValueError("پوشهٔ نصب یک پیوند است؛ حذف خودکار انجام نشد.")
    protected = [Path(session_dir), agent / "sessions", agent / "auth.json", agent / "models.json", agent / "api-keys-preserved.json"]
    if any(p.resolve().is_relative_to(install) for p in protected):
        raise ValueError("یکی از مسیرهای اطلاعات کاربر داخل پوشهٔ نصب است؛ برای حفظ اطلاعات، حذف متوقف شد.")
    bin_dir = agent / "bin"
    if bin_dir.resolve() != bin_dir or getattr(bin_dir, "is_junction", lambda: False)():
        raise ValueError("پوشهٔ راه‌انداز یک پیوند است؛ حذف خودکار انجام نشد.")
    shims = [bin_dir / name for name in ("pi", "pi.cmd", "pi.ps1", "pi-launcher.js")]
    if any(p.is_symlink() for p in shims):
        raise ValueError("راه‌انداز pi یک پیوند است؛ حذف خودکار انجام نشد.")
    targets = cleanup_targets(agent, session_dir, include_install=True) if reset_profile else [install] + [p for p in shims if p.exists()]
    if reset_profile:
        preserve_config_credentials(agent)
    staging = move_to_staging(agent, targets)
    try:
        remove_staging(staging)
    except OSError as error:
        raise RuntimeError("pi از مسیر اجرا خارج شد، اما پاک‌سازی بعضی فایل‌ها کامل نشد: " + str(staging)) from error
    try:
        bin_dir.rmdir()
    except OSError:
        pass


class Maintenance:
    def __init__(self, agent_dir, session_dir, node_hint="", *, direct=False, log=None):
        self.agent = Path(agent_dir).resolve()
        self.sessions = Path(session_dir).resolve()
        self.node_hint = node_hint
        self.direct = direct
        self.log = log or (lambda text: None)
        self.cancelled = threading.Event()
        self.process = None
        self.process_mutex = threading.Lock()

    def cancel(self):
        self.cancelled.set()
        with self.process_mutex:
            process = self.process
        if process and process.poll() is None:
            if os.name == "nt":
                subprocess.Popen(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
            else:
                process.terminate()

    def check_cancel(self):
        if self.cancelled.is_set():
            raise Cancelled("عملیات متوقف شد.")

    def download(self, url, limit):
        self.check_cancel()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if self.direct else urllib.request.build_opener()
        request = urllib.request.Request(url, headers={"User-Agent": "Pi-Chats-Desktop"})
        with opener.open(request, timeout=20) as response:
            if not response.geturl().startswith("https://"):
                raise ValueError("دانلود به مسیر ناامن هدایت شد.")
            result = response.read(limit + 1)
        self.check_cancel()
        if len(result) > limit:
            raise ValueError("پاسخ دریافتی بیش از اندازهٔ مجاز است.")
        return result

    def environment(self, info):
        env = dict(os.environ)
        env["PI_CODING_AGENT_DIR"] = str(self.agent)
        env["NO_COLOR"] = "1"
        env["TERM"] = "dumb"
        env["PI_CHATS_DIRECT"] = "1" if self.direct else "0"
        prepend = [str(self.agent / "bin")]
        if info.node:
            prepend.append(str(Path(info.node).parent))
        env["PATH"] = os.pathsep.join(prepend + [env.get("PATH", "")])
        if self.direct:
            for key in list(env):
                if key.lower() in ("https_proxy", "http_proxy", "all_proxy", "npm_config_proxy", "npm_config_https_proxy"):
                    env.pop(key)
            env["NO_PROXY"] = "*"
            env["npm_config_noproxy"] = "*"
            env["PI_CHATS_DIRECT"] = "1"
        return env

    def run_process(self, command, env):
        self.check_cancel()
        with self.process_mutex:
            self.check_cancel()
            process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       cwd=str(self.agent if self.agent.is_dir() else Path.home()), env=env,
                                       creationflags=NO_WINDOW, text=True, encoding="utf-8", errors="replace", bufsize=1)
            self.process = process
        try:
            for line in process.stdout:
                clean = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line).rstrip()
                if clean:
                    # External update/install output can contain authenticated URLs or keys.
                    # Keep progress without persisting arbitrary child-process output.
                    self.log(f"Pi command output received ({len(clean)} characters).")
            code = process.wait()
        finally:
            process.stdout.close()
            with self.process_mutex:
                self.process = None
        self.check_cancel()
        if code:
            raise RuntimeError(f"عملیات با کد {code} ناموفق بود؛ جزئیات را در گزارش بالا ببینید.")

    def other_pi_processes(self, info):
        # Read only process IDs, never command lines or credentials into the log.
        script = r'''$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';
$root=$env:PI_CHATS_INSTALL_ROOT.Replace('/','\'); $entry=$env:PI_CHATS_LAUNCHER.Replace('/','\');
@(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
  if (-not $_.CommandLine) { return $false }
  $command=$_.CommandLine.Replace('/','\')
  ($command.IndexOf($entry,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or
  ($command.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0)
} | ForEach-Object { [int]$_.ProcessId }) | ConvertTo-Json -Compress'''
        env = self.environment(info)
        env["PI_CHATS_INSTALL_ROOT"] = str(Path(info.prefix) / "install") if info.kind == "managed" else str(Path(info.launcher).parent)
        env["PI_CHATS_LAUNCHER"] = info.launcher
        import base64
        result = subprocess.run([powershell(), "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.b64encode(script.encode("utf-16le")).decode()],
                                env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, creationflags=NO_WINDOW)
        self.check_cancel()
        if result.returncode:
            raise RuntimeError("بررسی فرایندهای باز pi ممکن نشد؛ برای حفظ نصب، حذف انجام نشد.")
        data = json.loads(result.stdout.strip() or "[]")
        return data if isinstance(data, list) else [data]

    def npm_command(self, info):
        paths = [Path(info.node).parent / "node_modules/npm/bin/npm-cli.js"]
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        if npm:
            paths.append(Path(npm).parent / "node_modules/npm/bin/npm-cli.js")
        cli = next((p for p in paths if p.is_file()), None)
        if not cli:
            raise FileNotFoundError("برای حذف این نصب npm، مسیر npm پیدا نشد.")
        return [info.node, str(cli), "uninstall", "--global", "--ignore-scripts", "--no-fund", "--no-audit", "--prefix", info.prefix, info.package]

    def execute(self, operation, scope=""):
        if operation not in ("install", "check", "update", "uninstall") or scope not in ("", "--models", "--extensions", "--all"):
            raise ValueError("عملیات مدیریت نصب معتبر نیست.")
        self.check_cancel()
        before = discover(self.agent, self.node_hint)
        if operation == "install" and before.installed:
            return {"status": "already_installed", "version": before.version, "downloaded": False}
        with MaintenanceLock(before.prefix if before.kind == "managed" else self.agent):
            before = discover(self.agent, self.node_hint)
            if operation == "install":
                if before.installed:
                    return {"status": "already_installed", "version": before.version, "downloaded": False}
                if before.kind == "external":
                    raise RuntimeError(before.detail + "\nبرای جلوگیری از نصب تکراری، نصب خودکار متوقف شد.")
                self.log("دریافت نصب‌کنندهٔ رسمی از pi.dev…")
                source = self.download(INSTALLER_URL, 1024 * 1024)
                with tempfile.TemporaryDirectory(prefix="PiChats-install-") as directory:
                    folder = Path(directory)
                    official = folder / "official.ps1"
                    wrapper = folder / "run.ps1"
                    official.write_bytes(source)
                    wrapper.write_text(INSTALL_WRAPPER, encoding="utf-8-sig")
                    env = self.environment(before)
                    env["PI_LEGACY_INSTALL"] = "0"
                    env["PI_INSTALLER_API_BASE"] = "https://pi.dev/api/installer/releases"
                    self.run_process([powershell(), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(wrapper), "-SourcePath", str(official)], env)
                after = discover(self.agent, self.node_hint)
                if not after.ready:
                    raise RuntimeError("نصب‌کننده پایان یافت، اما اجرای آمادهٔ pi پیدا نشد؛ گزارش را بررسی کنید.")
                return {"status": "installed", "version": after.version}
            if operation == "check":
                self.log("بررسی اطلاعات نسخه در pi.dev…")
                latest = parse_release(self.download(RELEASE_URL, 1024 * 1024))
                status = "available" if not before.installed or version_key(latest) > version_key(before.version) else "current"
                return {"status": status, "version": before.version, "latest": latest}
            if not before.installed:
                raise RuntimeError("pi نصب نیست؛ ابتدا «نصب خودکار» را بزنید.")
            if operation == "update":
                if not before.ready:
                    raise RuntimeError("Node.js پیدا نشد؛ مسیر آن را در تنظیمات اتصال بررسی کنید.")
                if before.package != PACKAGE:
                    raise RuntimeError("این نصب قدیمی npm از فرمان به‌روزرسانی جدید پشتیبانی نمی‌کند. از نصب‌کنندهٔ رسمی pi.dev برای مهاجرت استفاده کنید.")
                self.log("اجرای pi update" + (" " + scope if scope else "") + "…")
                command = [before.node, before.launcher, "--agent-dir", str(self.agent), "update"] + ([scope] if scope else [])
                self.run_process(command, self.environment(before))
                after = discover(self.agent, self.node_hint)
                if not after.ready:
                    raise RuntimeError("پس از به‌روزرسانی، فایل‌های اجرای pi کامل نیستند؛ گزارش را بررسی کنید.")
                return {"status": "updated" if after.version != before.version or scope else "current", "version": after.version, "scope": scope}
            self.log("بررسی اجراهای باز pi…")
            processes = self.other_pi_processes(before)
            if processes:
                raise RuntimeError("pi در برنامه یا ترمینال دیگری باز است. ابتدا آن را ببندید و دوباره حذف را بزنید. شناسهٔ فرایند: " + ", ".join(map(str, processes)))
            self.check_cancel()
            from uninstall_data import KEY_BACKUP, clean_profile, cleanup_targets, preserve_config_credentials
            cleanup_targets(self.agent, self.sessions)
            preserve_config_credentials(self.agent)
            if before.kind == "managed":
                same_profile = Path(before.prefix).resolve() == self.agent
                remove_managed(before.prefix, self.sessions, reset_profile=same_profile)
                if not same_profile:
                    clean_profile(self.agent, self.sessions)
            elif before.kind == "npm" and before.ready:
                self.run_process(self.npm_command(before), self.environment(before))
                clean_profile(self.agent, self.sessions)
            else:
                raise RuntimeError("روش این نصب برای حذف خودکار پشتیبانی نمی‌شود؛ هیچ فایلی حذف نشد.")
            # Another installation on PATH may become visible after removal.
            remaining = discover(self.agent, self.node_hint)
            return {"status": "uninstalled", "anotherInstallation": remaining.installed,
                    "apiBackup": str(self.agent / KEY_BACKUP) if (self.agent / KEY_BACKUP).exists() else ""}
