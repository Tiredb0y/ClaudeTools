# Changelog

## 0.2.2 source-candidate preparation

- Prepared an isolated source-only candidate and documented its validation limits.
- Excluded the separately located Pi Chats maintenance source and executable because redistribution authority could not be verified.
- Removed candidate maintenance build packaging, the Tauri maintenance-resource entry, the Settings maintenance controls, and their frontend event/command wiring. Existing installed Pi data is not touched by preparing this source tree.
- Added a regression check for the maintenance exclusion and release resource profile.
- Corrected the packaged-MCP native fixture to locate source files relative to `CARGO_MANIFEST_DIR` (retained from the selected source snapshot).

This changelog describes candidate preparation; it is not a claim of a signed or accepted product release.
