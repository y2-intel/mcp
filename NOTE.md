# NOTE: fix npm publishing before releasing 0.5.0

`@y2-intel/mcp` 0.5.0 is on `main` (c403c64) but not on npm: npm `latest` is still 0.4.0.
Publish run [50550606039](https://github.com/y2-intel/mcp/actions/runs/50550606039)
passed `release:check` and then failed with `E401 Unauthorized`, because the repository
secret `NPM_TOKEN` is no longer valid.

Fix it once with one of the two options below, then publish. Both work from the CLI.
Your local npm (10.x) has no `npm trust`, so these commands run the current npm through
`npx -y npm@latest`.

## Option A (recommended): trusted publishing

GitHub Actions proves its identity to npm with OIDC, so there is no token to expire or leak.
`publish.yml` already has `id-token: write` and installs npm 11, which trusted publishing needs.

Requirements: two-factor authentication on your npm account (not a token that bypasses 2FA),
publish rights on `@y2-intel/mcp`, and only one trust configuration per package.

```sh
npx -y npm@latest login
npx -y npm@latest trust github @y2-intel/mcp --repo y2-intel/mcp --file publish.yml --allow-publish
npx -y npm@latest trust list @y2-intel/mcp
```

Then remove the stale secret so nothing falls back to it:

```sh
gh secret delete NPM_TOKEN -R y2-intel/mcp
```

## Option B: a new token

Create a granular token that can publish only this package, then store it as the secret.
`gh secret set` prompts for the value, so the token never lands in your shell history.
Never paste it into a chat or an issue.

```sh
npx -y npm@latest login
npx -y npm@latest token create --name y2-intel-mcp-publish --packages @y2-intel/mcp \
  --packages-and-scopes-permission read-write --expires 90
gh secret set NPM_TOKEN -R y2-intel/mcp
```

A token expires, which is how this broke; set a reminder for its expiry date, or prefer Option A.

## Publish and verify

```sh
gh workflow run publish.yml -R y2-intel/mcp --ref main
gh run watch -R y2-intel/mcp "$(gh run list -R y2-intel/mcp --workflow publish.yml -L 1 --json databaseId --jq '.[0].databaseId')"
npm view @y2-intel/mcp version   # expect 0.5.0
```

Delete this note once 0.5.0 is on npm.
