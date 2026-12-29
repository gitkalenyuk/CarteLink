# CarteLink development notes

This branch builds the Windows desktop application, local inference gateway and client adapters from Blood. The original implementation remains in Git history at `7e51465`. The browser prototype in `preview/` is a design reference and source of embedded artwork. The user-facing website lives in `docs/`.

## Build and verification

Run PowerShell 7 from the repository root on Windows x64.

```powershell
pwsh -NoProfile -File .\blood\build.ps1 -Bootstrap -Release -Lint -Test -Package
node .\blood\test\profile.mjs
node .\blood\test\signin.mjs
node .\blood\engine\test\wire-matrix.mjs
```

For later builds use `-Offline` instead of `-Bootstrap`. The build stages the Blood source files under `target/` and runs the compiler against the checked-in dependency lock. Keep file names unique across the runtime subdirectories.

Use synthetic credentials and temporary homes for integration tests. Client changes require preview, explicit confirmation, encrypted backup, verification and an undo path. The identity and profile layers keep secret-bearing records separate from snapshots and public diagnostic messages. An additional provider must validate its endpoint and reject credentials issued for a different service.

See [architecture](blood/docs/architecture.md), [testing](blood/docs/verification.md), [UI](DESIGN.md) and [contributing](CONTRIBUTING.md).
