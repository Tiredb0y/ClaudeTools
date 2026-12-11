# Contributing

This repository candidate does not yet have an approved public remote, contribution license process, maintainer roster, or issue tracker. Do not send patches or credentials to an assumed URL. The project owner must establish those channels and confirm the repository-wide license before public contributions are accepted.

For local work:

1. Work on a disposable copy and preserve existing user data and local evidence.
2. Use the lockfiles; do not run installer artifacts on a primary machine.
3. Keep generated resources, `.build/`, `node_modules/`, `dist/`, and Rust `target/` out of commits.
4. Run the checks listed in `BUILDING.md` and report commands, OS/tool versions, exit codes, and scope accurately.
5. Separate fixture results from native application, installer, Desktop, model, signing, and release acceptance.
6. Do not include access tokens, API keys, user profiles, Desktop configuration, queues/databases, or conversation contents in issues or test evidence.

No CI workflow or branch-protection policy is configured in this candidate. Maintainers should add those after repository ownership and signing/release policies are established.
