# Amarre <img align="right" src="./packages/webapp/public/assets/favicon.svg" alt="" width="64" height="64">

Save a public Instagram or X post when you don’t have time to try the idea. Amarre keeps the original link, summarizes the post, and suggests topics. Later, search for a phrase you remember, browse related notes on the knowledge map, or edit a note in Obsidian and sync it back.

Your collection lives on your computer or server. For summaries, choose local Qwen, your own Ollama instance, or an AI provider in setup.

[Website](https://amarre.link) · [Documentation](https://amarre.link/docs/)

## Run on your computer

Start Amarre in a terminal with Node.js 22.23.4 or newer.

```sh
npx amarre@latest
```

Open `http://127.0.0.1:8765/`. The terminal prints the path to `pairing_code`. Enter the code in your browser, finish setup, then open **Field guide menu → Save a post** and paste a link. [Desktop guide](https://amarre.link/docs/desktop/)

## Self-host with Docker

```sh
git clone https://github.com/charpeni/amarre.git
cd amarre
docker compose up --build --wait
docker compose exec amarre cat /data/pairing_code
```

By default, Compose publishes the app at `http://127.0.0.1:8765/` on the host. To share posts from your phone, bind to the host’s private LAN or VPN address. [Self-hosting guide](https://amarre.link/self-host/) · [Phone sharing](https://amarre.link/docs/phone/)

> [!WARNING]
> Never expose Amarre directly to the public internet. Use a trusted LAN or a private VPN such as Tailscale.

## Self-host on Proxmox VE

Run this command in the Proxmox host’s root shell to create a Debian LXC that starts Amarre at boot. [Proxmox guide](https://amarre.link/docs/proxmox/)

```sh
curl -fsSL https://raw.githubusercontent.com/charpeni/amarre/main/packages/tooling/proxmox.sh | bash
```

## Development

Install pnpm 12 and tar, then build and run the app from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build:app
./run-local.sh
```

`packages/webapp` contains the browser app and `packages/server` contains the Hono backend and CLI. Run `pnpm dev` to preview the separate Astro website and docs in `packages/website`.

On Cloudflare Workers Builds, connect `main`, build with `pnpm build:website`, and deploy with `npx wrangler deploy` from the repository root. Enable preview builds for pull requests. [Website deployment config](wrangler.toml)

To release on npm, set the version in the root `package.json` and publish a stable GitHub Release from that commit with the matching tag (e.g. `v0.2.0`). GitHub Actions tests, builds, and publishes `amarre` with provenance. Configure the npm trusted publisher for `charpeni/amarre`, workflow `publish.yml`, environment `npm`, with direct publishing enabled. [Release workflow](https://github.com/charpeni/amarre/actions/workflows/publish.yml)

Run `pnpm package:cli` to build the tarball and `pnpm smoke:cli` to test it in Chrome on Linux. Add new files that need to ship to `.dockerignore`, which lists the inputs for the release archives.

[AGPL-3.0-only](LICENSE) · [Third-party notices](THIRD_PARTY.md)
