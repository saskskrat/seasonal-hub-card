# 🎃🎄💘 Seasonal Hub

**Holiday lights and music for Home Assistant, set up once and run by themselves.** Pick your holidays, lights, speakers and playlists in an admin panel. When a season starts the house dresses itself, and when it ends everything goes back exactly as it was.

<!-- screenshots: add docs/img/panel.png and docs/img/card.png, then show them here -->

## What you get

| Part | What it does |
|---|---|
| **Seasonal Hub app** | A Home Assistant app with an admin-only sidebar panel. It holds your holidays, their dates, lights, speakers and Music Assistant playlists, and switches the house on and off by the calendar. It saves how everything was before it changes anything, so a restart can't lose the way back. |
| **Current holiday card** | One dashboard card for the whole year. It shows the holiday that is in season and disappears when none is. **Tap** lights up the house, **press and hold** adds the music, **double-tap** puts things back, and the small **ⓘ** explains it and holds the easter egg button. |
| **Holiday look** | Each holiday has its own look (Christmas red, Halloween orange, and so on). Each light gets the colour or matching effect it can really do. |
| **Ambience** | Gentle falling snow while Christmas is in season, falling leaves from September to November, and a code-drawn Santa and sleigh on December 24 and 25. Both are on by default, and either can be turned off. |

## Quick start

You need Home Assistant with apps (add-ons) and the Marketplace (HACS).

1. **Install the app.** Settings → Apps → App store → ⋮ → Repositories → add `https://github.com/saskskrat/seasonal-hub-card` → install **Seasonal Hub** → **Start**.
2. **Install the card.** In the Marketplace (HACS) add the same URL as a custom repository, category **Dashboard** (older name: *Plugin*), install **Seasonal Hub Card**, then reload your browser.
3. **Set up your holidays.** Open **Seasonal Hub** in the sidebar (admins only). In **Main settings** add your lights and, if you use Music Assistant, a playlist and speakers. Press **Save changes**.
4. **Add the card.** In the panel open **Dashboard cards**, pick a dashboard and view, and press **Add** on the **Current holiday card**.

That's it. Until a holiday is in season the card stays out of sight. Use **Try it now** on a holiday in the panel to see it work on your real house; it stays on until you press **Revert now**.

[App guide](app/DOCS.md) · [Changelog](CHANGELOG.md) · [The original standalone card](docs/standalone-card.md)

## Card options

```yaml
type: custom:seasonal-hub-app-card
current: true            # show whatever is in season, hide when nothing is
title: This season
tap_action: { action: activate }          # activate, activate-music, revert, toggle, music, egg, navigate, none
hold_action: { action: activate-music }
double_tap_action: { action: revert }
tooltips: true           # hover or focus the tile to see what each gesture does
ambience: true           # false stops this card starting snow or leaves
weather_entity: weather.home   # optional: heavier snow when it is snowing
```

- `holiday: christmas` shows one fixed holiday instead (the older per-holiday card; `show: always` keeps it visible off season).
- No card ever names a device or a service. A card only asks the app to run a holiday, and the app does what you saved in the panel.
- Hold and double-tap have no keyboard equivalent on the tile. Keyboard and screen-reader users press the tile (a tap) or open the ⓘ and use its buttons.

## How it works

The app publishes `sensor.seasonal_hub` (its state is how many holidays are in season) and one `binary_sensor.seasonal_hub_<holiday>_in_season` per holiday. A card sends a `seasonal_hub_command` event with a holiday id and `activate`, `revert` or `music`. The app looks up what to do in the configuration you saved. The panel is reachable only through Home Assistant's ingress gateway, and the app opens no network port.

These entities are created by the app, not by an integration, so they have no unique id: you can't rename them or give them an area, and the app republishes them on every start and every minute.

## What has and hasn't been checked

**Checked live:** the app installs from the store, connects, publishes its sensors, and activated then reverted a real light back to its exact original state. The cards render on a real dashboard.

**Not yet checked** (please tell me if one of these breaks for you):

- The look of the panel and the snow and Santa animations on your device, and press-and-hold and double-tap timing on a touch screen.
- Whether a Home Assistant restart briefly hides the card until the app republishes (about a minute at most).
- That a non-admin cannot use the panel's address.
- The 64-bit ARM (Raspberry Pi) build, and Home Assistant versions older than 2026.
- Music Assistant shuffle (it is applied after the playlist starts and may not always take).

## Development

```sh
bun install
bun run typecheck
bun run test
bun run build        # writes dist/seasonal-hub-card.js, commit it
bun run build:app    # writes app/dist, commit it
```

CI rebuilds the card bundle and warns if it differs from the committed file. A release is a tag `vX.Y.Z` that must equal the version in `package.json`.

## License

MIT, see [LICENSE](LICENSE).
