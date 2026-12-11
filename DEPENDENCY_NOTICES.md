# Dependency notices (inventory limitations)

This candidate contains package manifests and lockfiles, not vendored dependencies. It includes npm lockfiles for the root application and MCP server and a Cargo lockfile for the native application. The source archive does not contain `node_modules`, Cargo registry data, generated output, or the external Pi Chats project.

The candidate was built/tested against locally available dependency trees and Cargo cache. A complete license attribution/SBOM, dependency vulnerability review, clean-install verification, and complete offline dependency availability audit were not established. The earlier offline metadata query encountered an uncached `android_system_properties v0.1.6`; an online metadata attempt timed out without a complete inventory. Do not treat the lockfiles as a complete legal or security review.

Review each package's upstream license and notices before redistributing binaries or making a public release. Build scripts may execute native dependency lifecycle hooks; inspect and authorize them in an isolated environment before installation.

The excluded Pi maintenance implementation has separately pinned Python/PyInstaller build dependencies. Those materials and their source tree are not redistributed by this candidate. This notice does not establish or deny any third party's licensing rights.
