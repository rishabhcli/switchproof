# SwitchProof check

Shopify stops loading script tags on storefronts on March 1, 2027. A store where your app still loads through a script tag loses your feature that day, unless the merchant has switched on your app embed.

`check.mjs` tells you where one store stands. It's a single file with no dependencies. You need Node 22.15 or newer.

```sh
curl -O https://raw.githubusercontent.com/rishabhcli/switchproof/main/check.mjs
node check.mjs https://a-store-with-your-app.com
```

The first run lists what the store's home page loads: the script tags in Shopify's loader, your theme app extension assets under `cdn.shopify.com/extensions/`, and any `BEGIN app block` markers. Pick a distinctive part of your script URL and your extension handle (the folder name before the version number), then ask for a verdict:

```sh
node check.mjs https://a-store-with-your-app.com --script cdn.yourapp.com/app.js --embed yourapp-embed
```

| Verdict | Meaning |
| --- | --- |
| At risk | Script tag only. The feature stops on March 1 unless the merchant switches on your embed. |
| Double load | Script tag and app embed. Shopify warns this can render UI twice or count events twice. |
| Theme code | A copy of your script is hard-coded in the theme. It survives the cutoff, outside your app's control. |
| Migrated | App embed only. |
| Not detected | Neither on this page. Try `--path /products/<handle>` if your app only loads on product pages. |

It makes one GET request for the page, runs none of the page's scripts and never requests cart, checkout or admin pages. It needs no Shopify token or access scope.

## Checking every store that installed your app

The full version, [SwitchProof](https://payhip.com/b/z1LVw), runs the same detection across your whole install list and gives you:

- a report you can filter and search, with the evidence for each store
- Shopify's activation deep link and a ready-to-send merchant notice for every at-risk store
- CSV in and out with your own columns kept, resumable runs for up to 5,000 stores, and comparison with an earlier run (fixed, regressed, lost after a theme change)
- an optional [Context.dev](https://context.dev) fallback for stores that block automated requests
- a visual check that loads product pages with and without your script tag and compares screenshots

![Fleet report](docs/report.png)

![Store detail with activation link and notice](docs/store-detail.png)

![Command line run](docs/terminal.png)

The screenshots use a fictional 28-store demo. Every store is on `example.com`.

## Limits

A verdict describes the page that was fetched, on the published theme, at that moment. An embed that renders nothing on the checked page looks like no embed. Password-protected stores can't be read from outside.

Bugs and questions: open an issue.

MIT License for `check.mjs`.
