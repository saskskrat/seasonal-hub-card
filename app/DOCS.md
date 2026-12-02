# Seasonal Hub

Dresses your house for the holidays by itself. You choose the holidays, lights, speakers and music in this app's admin panel; the app switches everything on when a season starts and puts it all back when it ends.

## Open the panel

Admins see **Seasonal Hub** in the sidebar. You can also use *Settings → Apps → Seasonal Hub → Open web UI*.

## Set up once, in Main settings

Open the **Main settings** tab. Everything you set here applies to every holiday.

1. **Lights and devices:** add a device. The default, **Holiday look**, gives it that holiday's own colour, brightness and, if the light offers a matching effect, that effect. You can also choose on, off or a scene, or set one light's look yourself. Before anything changes, the app saves how each light and switch was.
2. **Music (optional, needs Music Assistant):** press *Find instances*, search for a playlist, choose one, and add speakers with a volume.
3. **When the season ends:** the default restores everything exactly as it was.
4. **Save changes.**

## Ambience

Gentle falling snow while Christmas is in season, and falling leaves in September, October and November. They show on any dashboard that has a Seasonal Hub card, and both are on by default. A card can opt out with `ambience: false`. Nothing falls for anyone whose device asks to reduce motion.

## Change one holiday

Open the **Holidays** tab and tap a holiday.

- **Holiday look:** each holiday has a preset (Christmas is red, Halloween orange, and so on) that you can change. The panel reads your lights from Home Assistant and shows which effects each one offers, and which of them match the holiday. Lights without colour, or without effects, just get what they can do. It also lists scenes with the holiday's name and adds them with one click.
- **Schedule:** leave the default dates, or change them. Easter and Thanksgiving move each year on their own.
- **Devices, Music and When the season ends** each have a **Use the main settings** switch, on by default. Turn it off to give that holiday its own list, which starts as a copy of the main one. Turn it back on and the main settings apply again (your holiday-specific values are kept, just not used).
- Use **Try it now** to run it on your real house. It stays on until you press **Revert now**.

From then on the app handles it. It checks the calendar every minute and also when Home Assistant starts, so a restart or a few days of downtime never loses the way back.

## Put it on a dashboard

Open the **Dashboard cards** tab, pick a dashboard and a view, and press **Add**. Or copy a snippet and paste it into *Edit dashboard → Add card → Manual*. The card comes from the Marketplace (category *Plugin*) in this same repository.

To take a card off again, use the Remove button beside it in the same tab. Each holiday's colour is set in its editor (every holiday has a default, and you can reset it). You can also choose the card's colour there: your theme's colour, or the holiday's colour as the background with text that stays easy to read (also `color_mode: holiday` in the card's YAML). Before pressing Add you can choose the position (top or bottom), the section (an existing one, a new one-column section, or a new section across the whole dashboard) and the width inside the section (full, half, a third or a quarter); sections and widths exist only in sections views. The app changes a dashboard only when an admin presses Add. It saves the dashboard as it was first, never adds a card twice, and **Undo** puts it back unless someone has edited the dashboard since. Only dashboards edited in the Home Assistant interface can be changed, not YAML ones, and a view that shows a single card (a *panel* view) is skipped.

- **Current holiday card (recommended):** one card for the whole year. It shows whichever holidays are in season right now and disappears from the dashboard when none are. It looks like the original holiday tile: a round holiday icon, "Christmas is coming!" and what a tap does. **Tap** lights up the house, **press and hold** lights up the house and plays the music, **double-tap** puts things back. The small **ⓘ** in the corner explains this and opens the Activate, Revert, music and easter egg buttons. Hover or focus the tile for a tooltip. Change any gesture with `tap_action`, `hold_action` and `double_tap_action` (each `action` is one of `activate`, `activate-music`, `revert`, `toggle`, `music`, `egg`, `navigate` with a `navigation_path`, or `none`). `tooltips: false` turns the tooltips off.
- **Launcher card:** one card that expands to every enabled holiday.
- **Holiday card (v1, the older method):** one per holiday. It disappears when that season is over and comes back when the next one starts. It still works and has the same gestures and tooltips, but the current holiday card does the same job with one card.

## Good to know

- Who can run a holiday from a card is your choice, in *Main settings → Who can run holidays from a card*: admins only (the default), anyone signed in to Home Assistant, or anyone who knows a password. The panel itself is always admin-only.
- **The password:** any text, no rules. You can change or remove it in the same section. The app stores only a scrambled key, and the card asks for it once each time the page loads. It keeps guests and kids out, but it is not strong security: anyone on your network who is signed in can try guesses (five wrong tries pause it for a minute). Use admins only for anything that matters.
- Choosing *Anyone* or *Password* makes the app create a small script, `script.seasonal_hub_run`, because Home Assistant only lets admins fire events. The script only passes the request to the app. Choosing admins only again removes it. Please don't edit it; the app replaces it.
- Entities named `sensor.seasonal_hub` and `binary_sensor.seasonal_hub_<holiday>_in_season` are created by this app. Home Assistant forgets them when it restarts; the app recreates them within a minute.
- Your settings and snapshots live in the app's own data folder and are included in Home Assistant backups.
- The app opens no network port. The panel is reachable only through Home Assistant.
