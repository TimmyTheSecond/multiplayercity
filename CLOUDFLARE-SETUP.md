# Cloudflare multiplayer Worker setup

The website remains hosted on GitHub Pages. This Worker is a separate online WebSocket backend.

## GitHub Actions secrets

In the repository, open **Settings → Secrets and variables → Actions** and add:

- `CLOUDFLARE_API_TOKEN`: an API token with permission to edit Workers Scripts for the Cloudflare account.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID that owns the `multiplayersystems` Worker.

After both secrets exist, pushing changes to `worker.js` or `wrangler.jsonc` on `copilot/add-multiplayer-modes` runs the deployment workflow. You can also run it from **Actions → Deploy Cloudflare multiplayer Worker → Run workflow**.

The deploy uses Wrangler to register the `GameRoom` Durable Object class and its `GAME_ROOMS` binding. The browser client connects to:

`wss://multiplayersystems.joethecoolest12.workers.dev/channel?name=...`

Do not commit API tokens or account credentials to the repository.
