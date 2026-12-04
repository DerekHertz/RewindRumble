# Contributing

Thanks for helping. Small, focused pull requests are easiest to review.

## Run it

You need Node.js 22, pnpm 12 (`package.json` pins the version) and a stable Rust toolchain.

```sh
pnpm install
pnpm build                                   # web and TypeScript packages
RR_WEB_DIST=apps/web/dist pnpm dev:server    # Rust server: GM/TV on 127.0.0.1:3001, submit on 127.0.0.1:3002
pnpm dev:web                                 # optional: Vite hot reload on :5173
```

The [README quickstart](README.md#quickstart-with-the-demo-pack) has the PowerShell form, the
`RR_GM_BIND=0.0.0.0:3001` setting for phones on your Wi-Fi, and the Demo Family walkthrough.

## Test before you open a PR

There is no CI. Run the checks locally and say in the PR that they pass:

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
pnpm --filter @rewind-rumble/web test
pnpm -r typecheck
pnpm --filter @rewind-rumble/web build
```

If you touch the server's routing, `gm_guard`, invites, uploads or the store, also run
`sh verification/run.sh` (or `powershell -ExecutionPolicy Bypass -File verification/run.ps1`).

## Conventions

- Use `cargo` for the Rust crates and `pnpm` for everything else; don't add npm or yarn lockfiles.
- Keep `:3002` limited to the submit routes. GM, room and WebSocket routes belong on `:3001` only.
- Never commit real family data. `content/local/` is gitignored; use the fictional Demo Family in tests
  and screenshots.
- Don't commit secrets, invite tokens or `.env` files.

## Claude Code

The committed `.claude/settings.json` turns off some plugins (`enabledPlugins` set to `false`) and blocks
the `tldraw`, `nvidia-app` and `memory-monitor` MCP servers by name (`deniedMcpServers`) in every Claude
Code session in this repo, so agent sessions don't start extra MCP processes. To turn a plugin back on
for yourself, set it to `true` in `.claude/settings.local.json`. A denied server can't be re-enabled from
any settings file; start that session with `--setting-sources user,local` to skip the project file.

## Media

Any audio, image or model you add must be CC0 or CC BY (or made for this project), and it needs a row in
[CREDITS.md](CREDITS.md) with its title, author, source link and license. For CC BY, add the
attribution text too.

By contributing, you agree your code is released under the [MIT License](LICENSE).
