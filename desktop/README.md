# Desktop app

An independent project, not made, endorsed or supported by Innomar. If something goes wrong, [tell us](https://github.com/patrick-morrison/winwell-sub-bottom-profiler-viewer/issues).

The same viewer as a program for Mac, Windows and Linux, built with [Tauri](https://tauri.app/). It works without the internet, apart from the satellite photo. VR and AR stay on the website.

- **Projects** are `.sbproj` files. They are the website's workspace files under another name, so either opens in both.
- **Tabs** hold a project each. On Windows and Linux they are windows.
- The app remembers where a project's survey files are. If they have moved, it looks beside the project and in the folders there, then asks. Those locations stay on the computer and are not written in the project.
- After the first save, changes save by themselves. The app keeps a copy of a project from before each session's changes, in `backups` in its own data folder.
- **Updates:** it asks GitHub for a newer version when it opens, and downloads it. **Restart to update** then appears at the top. Your projects come back afterwards.

## Build it

You need [Rust](https://rustup.rs/) and Node.

```
npm install
npm run build
```

On Windows and Linux, run `npx tauri build` in place of the second line. `stage.mjs` copies the website's files into `dist/` first, so the app always has the same code as the page. `web/` holds the two files only the app uses. To run the tests, do `node stage.mjs` here once, then `cargo test` in `src-tauri/`.

## Release a new version

1. Put the new number in `version` in `src-tauri/tauri.conf.json`, and commit it to `main`.
2. Tag it with the same number and push the tag: `git tag v0.2.0 && git push origin v0.2.0`.
3. GitHub builds all three and drafts a release. Try it, then press **Publish**. Installed copies pick it up from there.

Updates are signed. The private key is kept off GitHub's pages, in the repo's secrets as `TAURI_SIGNING_PRIVATE_KEY`, with its password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep a copy somewhere safe. Without it, installed copies can never be updated again.

The Mac app is also signed and checked by Apple, so it opens without a warning. That needs a paid Apple developer account and five more secrets:

- `APPLE_CERTIFICATE`: a **Developer ID Application** certificate exported from Keychain Access as a `.p12`, in base64.
- `APPLE_CERTIFICATE_PASSWORD`: the password chosen for that export.
- `APPLE_API_ISSUER`, `APPLE_API_KEY` and `APPLE_API_KEY_FILE`: the issuer ID, key ID and `.p8` file of an App Store Connect API key with Developer access.

Builds from pull requests are only for trying. They are not signed by Apple.
