# macOS release procedure

The supported target is Apple Silicon, macOS 14 or later. Build on Apple Silicon with Python 3.11 and Node 22.12+. The pinned NumPy/PyTorch wheels determine the minimum OS version.

1. Install dependencies using the README commands.
2. Run backend/frontend tests and type checks.
3. Run `npm run dist` from the repository root.
4. Run the packaged-app E2E command in the README.
5. Mount the DMG, copy ShotCheck to Applications, and validate on a separate clean Mac before public release.

The PyInstaller spec builds a directory containing Python, libraries, OpenCLIP configuration/tokenizer resources, and executable code. Electron's `extraResources` includes that directory and the pinned model checkpoint outside `app.asar`. The app does not run the user's Python or Node installations.

The packaging script signs and creates archives in an OS temporary directory before copying the finished DMG and ZIP into `release/`. The unpacked app goes into `~/Library/Caches/ShotCheck/builds/mac-arm64/` and is signature-verified there. It is deliberately not linked from the checkout: File Provider can follow app symlinks and add metadata to their targets. This avoids macOS File Provider restoring Finder metadata during signing or after copying an app into a synced Desktop/Documents folder. Only generated application files have extended attributes cleared. Close the build-cache application before rebuilding it. A previous generated build is replaced by the successful build and can be regenerated from source.

The default electron-builder configuration uses `identity: '-'` and disables hardened runtime for an ad-hoc local build. This produces a runnable local artifact, but does not establish a trusted publisher identity for Gatekeeper.

For a public release, the owner must provide Apple Developer ID signing and notarization credentials. Configure electron-builder's mac identity, hardened runtime, entitlements, and notarization using those credentials. Sign nested Python binaries consistently with the application. Do not store certificates, passwords, or API keys in the repository. Validate the signed artifact again; this flow has not been exercised without an Apple signing identity.

No publishing, upload, or App Store workflow is configured.

Reference: [electron-builder macOS configuration](https://www.electron.build/mac/) and [PyInstaller specification files](https://pyinstaller.org/en/stable/spec-files.html).
