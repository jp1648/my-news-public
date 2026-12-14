# My News

A local reading shelf for news and videos. Search Currents and YouTube, keep the results in SQLite, and revisit a topic with a saved filter. Refreshes are manual. The app stores previews and links, not full articles or videos.

## Try it offline

Use Node.js 25 or newer with npm. There are no third-party package dependencies or installation steps. Run these commands from the repository root:

```sh
npm test
npm run news -- refresh currents --fixture test/fixtures/currents.json
npm run news -- refresh youtube --fixture test/fixtures/youtube.json
npm run news -- feed
npm run news -- collection put videos --source youtube
npm run news -- feed --collection videos
npm run news -- feedback set currents synthetic-1 like
npm run news -- feedback list
```

The fixtures contain fictional items. A collection stores search filters, not copies of the results. Feedback is a history of actions, not a ranking system.

## Local web app

With OpenSSL 3 or newer on your PATH, run `npm start`. The server listens at **https://127.0.0.1:8443** by default.

1. The server creates a local development certificate. Use a dedicated development browser profile that trusts the generated `.data/local-web/ca-cert.pem` certificate. Keep all private keys on your machine.
2. Open the local URL and enter the code from `.data/local-web/pairing-code.txt`. Anyone with the code and network access to the server can pair. Restarting the server invalidates sessions and generates a new code.
3. To fetch live items, configure a provider key before starting the server, then select the source, enter a search term and click **Refresh source**.

The web app uses a separate library from the CLI, so the CLI fixtures do not appear in the browser. This is a single-user development server, not a public hosting setup. Keep it on loopback unless you specifically need a trusted private network.

## Optional live sources

Set `CURRENTS_API_KEY` or `YOUTUBE_API_KEY` in your environment. Alternatively, use an untracked `secrets.txt` file in the repository root with one `NAME=value` per line. Environment variables take precedence. Live requests use your own provider quotas.

```sh
npm run news -- refresh currents --query "quantum computing" --limit 5
npm run news -- refresh youtube --query "space telescopes" --limit 5
npm run news -- feed --query "space"
```

The CLI also supports read-only public NFL roster context via `npm run news -- context sleeper --user NAME`. It is separate from the news feed.

## Data and privacy

The CLI stores data in `.data/library.sqlite`; the web app uses `.data/local-web/`. Items expire after 30 days. Saving feedback does not extend retention. Keep local databases, pairing codes, certificates and credentials out of Git.

This edition runs independently, with no hosted backend, shared account or cloud deployment configuration.
