# Setup prompt for a Claude Code session on the Mac

Paste everything below the line into Claude Code, started in the blindfill folder.

---

Set up blindfill on this Mac. The repo is the current folder. Stop and tell me if any step fails; do not work around a
failed check.

1. Check `node --version` (need 20+), `bw --version`, `bw status`. If bw is missing: `brew install bitwarden-cli`.
   If `bw status` is not "locked" or "unlocked", stop and tell me to run `bw login` myself.
2. Run `npm install`, then `git config core.hooksPath scripts/hooks`, then `npm test` and report the pass count.
3. Run `scripts/install-macos.sh` and answer y. It compiles the Touch ID helper, writes the native host for Chrome
   and creates config.json with github.com and www.amazon.com on the auto-approve list.
4. Register the MCP server for Claude Code at user scope:
   `claude mcp add --scope user blindfill -- "$(command -v node)" "$PWD/packages/mcp/src/main.js"`
5. Publish: `gh repo create ZachFara/blindfill --public --source . --remote origin`, then push all branches with
   `git push -u origin --all`. Open a PR from fix/e2e-navigation-race into main, and a second PR from
   feat/auto-approve into main, each with a short what/why/how-tested body from PROGRESS.md. Do not merge them.
6. Tell me to load the extension: chrome://extensions, Developer mode on, Load unpacked, pick this repo's
   `extension` folder. Then ask me to fully quit and reopen Chrome.
7. After I confirm, check that `~/Library/Application Support/blindfill/broker.sock` exists. If not, read the last
   lines of `~/Library/Application Support/blindfill/broker.log` (it holds statuses only) and diagnose.
