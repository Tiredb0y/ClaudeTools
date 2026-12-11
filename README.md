# ClaudeTools

Windows desktop workspace for Pi, Claude Code, and the Claude Desktop message bridge. The GitHub repository is named **ClaudeTools**; the application, installer identity, and Windows registration remain **CloudTools 0.2.2**.

## Download

Download [CloudTools_0.2.2_x64-setup.exe from Releases](https://github.com/Tiredb0y/ClaudeTools/releases/tag/v0.2.2-preview.20261211). The same setup is checked in under [`installers/`](installers/), with its SHA-256 and build receipt.

This is an **unsigned prerelease**. Installer compilation and extraction/readback passed; installation, upgrade, and uninstall in a disposable Windows environment remain **BLOCKED**. The guard requires per-user installation and rejects conflicting installations. The repository is public. Signing and third-party redistribution prerequisites remain unresolved; publication does not establish release qualification or license clearance.

Windows x64 and WebView2 are required. Node/Pi, Claude Code, Claude Desktop, Chrome, provider access, and their authentication are separate prerequisites for the corresponding features. Install the Desktop extension through its explicit consent flow. The setup uses the standard installed application environment; the optional PowerShell launcher supports a separate portable data directory.

## Source

The repository contains the React/TypeScript frontend, Rust/Tauri backend, MCP/Claude bridge sources, Desktop extension sources, maintenance Python sources, installer authoring, lockfiles, and regression tests. Generated dependencies, caches, credentials, browser profiles, private sessions, databases, and private runtime evidence are excluded.

See [BUILDING.md](BUILDING.md) for build commands. [Historical documentation](docs/historical/) is retained with its original scope; current qualification takes precedence.

## Verification status

The underlying application passed 86 native tests and production UI navigation, synthetic creation, restart persistence, recorded owned-process shutdown, and dedicated Chrome-profile checks. The mission matrix contains **32 grouped cases: 21 PASS, 0 FAIL, 9 BLOCKED, 2 NOT TESTED**. These totals describe the application mission before this installer packaging step.

The new setup was compiled from the exact qualified executable and companion files, then extracted without execution. All ten application payload files matched their input SHA-256 values. [Installer receipt](installers/BUILD_RECEIPT.json) records this separate scope.

[Engineering report](qualification/FINAL_ENGINEERING_REPORT.md), [security report](qualification/FINAL_SECURITY_REPORT.md), and [test matrix](qualification/FINAL_TEST_RESULTS.json) retain the remaining authentication, designated-user, installer/maintenance lifecycle, signing, license, and benchmark limits. The [997-record build-input SBOM](qualification/FINAL_DEPENDENCY_SBOM/README.md) is incomplete and is not license or vulnerability clearance.

The root MIT license applies only where its provenance supports that license. Third-party and maintenance redistribution rights remain subject to their own terms; see [LICENSE_PROVENANCE.md](LICENSE_PROVENANCE.md) and [DEPENDENCY_NOTICES.md](DEPENDENCY_NOTICES.md).
