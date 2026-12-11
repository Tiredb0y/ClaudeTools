from pathlib import Path
import subprocess, json, os, datetime

ROOT = Path(__file__).resolve().parents[1]
I = ROOT / "src-tauri" / "installer"
B = ROOT / ".build" / "installer"
P = ROOT / "src-tauri" / "target" / "x86_64-pc-windows-msvc" / "release"
A = ROOT / ".build" / "installer-output"
WIX = Path(os.environ.get("CLOUDTOOLS_WIX_HOME", str(Path(os.environ.get("LOCALAPPDATA", "")) / "tauri" / "WixTools314")))
CSC = os.environ.get("CLOUDTOOLS_CSC", r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")
NSIS = os.environ.get("CLOUDTOOLS_NSIS_MAKENSIS", str(Path(os.environ.get("LOCALAPPDATA", "")) / "tauri" / "NSIS" / "Bin" / "makensis.exe"))

def main():
    if not P.is_dir():
        raise SystemExit("Build the x64 Tauri release payload before packaging installers.")
    expected_license = r"{\rtf1\ansi CloudTools 0.2.2 local unsigned evaluation build. Source licenses and provenance limitations are retained in the accompanying source documentation. Installation does not grant redistribution rights. User data is preserved on uninstall.}"
    if (I / "license.rtf").read_text(encoding="utf-8") != expected_license:
        raise SystemExit("Installer license input differs from the retained local evaluation text.")
    B.mkdir(parents=True, exist_ok=True)
    (B / "logs").mkdir(parents=True, exist_ok=True)
    (B / "temp").mkdir(parents=True, exist_ok=True)
    A.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, TEMP=str(B / "temp"), TMP=str(B / "temp"))
    results = []
    def run(name, cmd):
        with (B / ("logs/" + name + ".stdout.log")).open("wb") as stdout, (B / ("logs/" + name + ".stderr.log")).open("wb") as stderr:
            result = subprocess.run(cmd, env=env, stdout=stdout, stderr=stderr)
        results.append({"name": name, "command": cmd, "exitCode": result.returncode, "utc": datetime.datetime.now(datetime.timezone.utc).isoformat()})
        (B / "packaging_commands.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
        if result.returncode:
            raise SystemExit(f"Installer packaging command failed: {name}")
    guard = B / "CloudToolsInstallerGuard.exe"
    run("compile_guard", [CSC, "/nologo", "/target:exe", "/platform:x64", "/optimize+", "/reference:System.Windows.Forms.dll", "/out:" + str(guard), str(I / "InstallerGuard.cs")])
    run("wix_candle", [str(WIX / "candle.exe"), "-nologo", "-arch", "x64", "-dSourceRoot=" + str(ROOT), "-dPayloadRoot=" + str(P), "-dGuardPath=" + str(guard), "-dInstallerRoot=" + str(I), "-out", str(B / "CloudTools.wixobj"), str(I / "main.wxs")])
    run("wix_light", [str(WIX / "light.exe"), "-nologo", "-ext", "WixUIExtension", "-sice:ICE38", "-sice:ICE43", "-sice:ICE64", "-out", str(A / "CloudTools_0.2.2_x64_en-US.msi"), str(B / "CloudTools.wixobj")])
    run("nsis", [NSIS, "/V3", "/DOUTPUTFILE=" + str(A / "CloudTools_0.2.2_x64-setup.exe"), "/DPAYLOADROOT=" + str(P), "/DGUARDPATH=" + str(guard), str(I / "installer.nsi")])
    print(json.dumps(results, indent=2))

if __name__ == "__main__":
    main()
