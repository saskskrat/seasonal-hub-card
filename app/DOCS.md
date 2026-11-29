# Seasonal Hub

Dresses your house for the holidays by itself. You choose the holidays, lights, speakers and music in this app's admin panel; the app switches everything on when a season starts and puts it all back when it ends.

## Open the panel

Admins see **Seasonal Hub** in the sidebar. You can also use *Settings → Apps → Seasonal Hub → Open web UI*.

## Set up a holiday

1. **Holidays** tab → tap a holiday.
2. **Schedule:** leave the default dates, or change them. Easter and Thanksgiving move each year on their own.
3. **Lights and devices:** add a device and pick what it does (on with a colour and brightness, off, or a scene). Before anything changes, the app saves how each light and switch was.
4. **Music:** press *Find instances*, then *Load playlists*, choose one, and add speakers with a volume.
5. **When the season ends:** the default restores everything exactly as it was.
6. **Save changes.** Use **Try it now** to check it on your real house.

From then on the app handles it. It checks the calendar every minute and also when Home Assistant starts, so a restart or a few days of downtime never loses the way back.

## Put it on a dashboard

Open the **Dashboard cards** tab, copy a snippet, and paste it into *Edit dashboard → Add card → Manual*. The card comes from the Marketplace (category *Plugin*) in this same repository. The app never edits your dashboards itself.

- **Launcher card:** one card that expands to every enabled holiday.
- **Holiday card:** one per holiday. It disappears when that season is over and comes back when the next one starts.

## Good to know

- Only Home Assistant **admins** can run a holiday from a card. The panel itself is admin-only.
- Entities named `sensor.seasonal_hub` and `binary_sensor.seasonal_hub_<holiday>_in_season` are created by this app. Home Assistant forgets them when it restarts; the app recreates them within a minute.
- Your settings and snapshots live in the app's own data folder and are included in Home Assistant backups.
- The app opens no network port. The panel is reachable only through Home Assistant.
