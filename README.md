# 🎃🎄💘 Seasonal Hub Card

**One tidy card that switches your whole house into holiday mode: lights, devices, music and a bit of seasonal magic.**

A HACS dashboard card for Home Assistant. A compact launcher opens a popup that lists every holiday you configured, with Activate, Revert and Play-music buttons, plus a hidden overlay easter egg for each holiday.

> [!IMPORTANT]
> **Honest status:** this card was built and unit-tested against mocked Home Assistant objects only. It has **not** been run in a live Home Assistant yet. See [Status](#-status-what-is-untested).

## 🧩 New: the Seasonal Hub app (v0.2)

This repository now holds two things that work together:

| Part | What it is | Where |
|---|---|---|
| **Seasonal Hub app** | A Home Assistant app with an **admin-only sidebar panel**. You set up every holiday there: dates, lights, speakers, Music Assistant playlists, how things are put back. Its backend switches the house on and off by itself, and keeps snapshots on disk so a restart cannot lose the way back. | `app/` |
| **Dashboard cards** | `custom:seasonal-hub-app-card`: one launcher card, or one card per holiday that **hides itself off season**. They hold no devices and call no device services; they only ask the app to run a holiday. | `src/appcard.ts` |
| **Standalone card** | The original `custom:seasonal-hub-card`, configured in YAML, no app needed. Unchanged. | `src/card.ts` |

**Install the app:** Settings → Apps → App store → ⋮ → Repositories → add this repository's URL → install **Seasonal Hub** → Start. It appears in the sidebar for admins (and under Settings → Apps → Seasonal Hub → *Open web UI*). Then install the cards from the Marketplace (category *Plugin*) and press Add on a card in the panel's **Dashboard cards** tab (or copy its code).

**How the pieces talk:** the app publishes `sensor.seasonal_hub` and one `binary_sensor.seasonal_hub_<holiday>_in_season` per holiday (no device names in them). A card sends a `seasonal_hub_command` event with a holiday id and one of `activate`, `revert`, `music`. The app looks up what to do in the configuration the admin saved. The panel is reachable only through Home Assistant's ingress gateway, and the app opens no network port.

**Verified live:** the app installs from the app store, connects, publishes the sensors, and activated then reverted one real light back to its exact original state. **Not verified:** everything else was tested against a fake Home Assistant (a real WebSocket server speaking the protocol) and a mocked DOM; nobody has looked at the panel or the cards in a real browser yet. Open questions are listed in [Status](#-status-what-is-untested): who may fire the command event (probably admins only), how the published sensors behave across a Home Assistant restart, and the panel's look in a real browser.

[Screenshots](#-screenshots) · [Requirements](#-requirements) · [Install](#-install-with-hacs) · [Configuration](#-configuration) · [Holidays](#-built-in-holidays-and-options) · [Easter eggs](#-easter-eggs) · [Automation](#-automatic-activation-needs-an-automation) · [Status](#-status-what-is-untested) · [Before you publish](#-before-you-publish)

---

## 📸 Screenshots

**No screenshots were produced.** The card has never been rendered in a real dashboard, and a mocked DOM is not a screenshot. Placeholders:

| Launcher | Popup | Visual editor |
|---|---|---|
| _not yet captured_ | _not yet captured_ | _not yet captured_ |

## ✅ Requirements

- Home Assistant **2024.10 or newer** (minimum is a best guess from the generated automation syntax; unverified).
- HACS, to install it the easy way.
- **Optional:** the Music Assistant integration, for playlists. Without it the lights and devices still work; music steps just report a failure.
- A modern browser with Canvas support. Animations are skipped when the OS asks for reduced motion.
- Dashboard sections view: the card reports a default size (6 of 12 columns, one row) through `getGridOptions`. Not yet seen in a live dashboard.

## 📦 Install with HACS

1. Home Assistant 2026.11 and newer: Settings → Marketplace → add a custom repository. Older versions: HACS → three-dot menu → **Custom repositories**.
2. Add `https://github.com/OWNER/seasonal-hub-card` with category **Plugin** (HACS calls it *Dashboard*). `OWNER` is a placeholder: replace it with the GitHub account that publishes the repository.
3. Install **Seasonal Hub Card**, then reload the browser.
4. Edit a dashboard → **Add card** → **Seasonal Hub Card**, and use the visual editor.

Manual: copy `dist/seasonal-hub-card.js` to `config/www/`, add it under *Settings → Dashboards → Resources* as a JavaScript module (`/local/seasonal-hub-card.js`).

## ⚙️ Configuration

Everything lives in the card config (YAML or visual editor). Unknown keys are dropped when the card reads its settings, entity IDs are validated and entity counts are capped.

```yaml
type: custom:seasonal-hub-card
title: Seasons
weather_entity: weather.home              # optional: heavier Christmas snow when snowy
music_assistant_entry: 01JEXAMPLEENTRYID  # optional: Music Assistant config entry id
confirm_threshold: 5                      # confirm when an action touches >= 5 entities (0 = always). Scripts and buttons always confirm
tap_action:                               # optional launcher action, default opens the popup
  action: open-panel                      # open-panel | seasonal-hub.egg | activate | revert | music
  # holiday: halloween                    # needed for every action except open-panel
holidays:
  - id: halloween                         # built-in ids: halloween christmas valentines stpatricks easter canadaday thanksgiving
    enabled: true
    window: { start: "10-01", end: "10-31" }   # optional override, MM-DD (may wrap the new year)
    devices:
      - entity: light.living_room_lamp
        behavior: on                      # on | off | none | scene
        color: "#ff7a00"
        brightness: 60                    # percent
        effect: candle
      - entity: switch.porch_lights
        behavior: on
      - entity: light.hallway
        behavior: scene
        scene: scene.spooky_mood
    speakers:
      - entity: media_player.kitchen_speaker
        volume: 35                        # percent
        shuffle: true
    playlist:
      uri: library://playlist/7           # chosen in the editor from your Music Assistant library
      name: Spooky Mix
    music_on_activate: true
    revert:
      mode: snapshot                      # snapshot | script | none
      # script: script.holidays_off       # for mode: script
      stop_music: true
  - id: birthday                          # custom holiday: needs name, emoji and a window
    name: Birthday
    emoji: "🎂"
    window: { start: "06-01", end: "06-02" }
```

If `holidays` is omitted, all seven built-ins are listed with no devices, and the popup says nothing is set up yet.

**The visual editor keeps your YAML.** It hands back your original config with only your changes merged in: keys it does not know (`visibility`, `grid_options`, `view_layout`, ...) are kept, and defaults you never wrote (such as the seven built-in holidays) are not written out until you change one of them. A holiday you edit is rewritten in compact form, but only the parts you changed: everything the card ignores stays in your YAML exactly as written (a holiday with an invalid id such as `My-Holiday`, holidays past the limit of 20, devices or speakers it rejects, and unknown keys inside `devices`, `speakers`, `playlist`, `revert` and `window`). The editor shows a warning box that lists them, because the card does not use them. To remove one, edit the YAML.

### How an action works

| Step | What the card calls |
|---|---|
| Snapshot (revert mode `snapshot`) | `scene.create` with `snapshot_entities`, before anything changes. If the snapshot fails, nothing is changed. Only `light`, `switch` and `input_boolean` entities are snapshotted. An existing snapshot is never overwritten. |
| Device | `light.turn_on` (colour, brightness, effect), `*.turn_on` / `*.turn_off`, `scene.turn_on`, `script.turn_on`, `input_button.press` |
| Music | per speaker: `media_player.volume_set`, `music_assistant.play_media` (`media_type: playlist`, `enqueue: replace`), then `media_player.shuffle_set` (only if the play call succeeded) |
| Revert | snapshot mode: first checks that the snapshot exists, then `media_player.media_stop`, `scene.turn_on` on the snapshot and `scene.delete`. Script mode: `media_player.media_stop`, then `script.turn_on` |

Only these domains are ever called: `light`, `switch`, `scene`, `media_player`, `music_assistant`, `input_boolean`, `input_button`, `script`. Each domain has its own short list of allowed services. Limits: 30 devices and 8 speakers per holiday, 20 holidays.

Every call is isolated: a failing device never stops the others, and the popup shows a ✓, ✗ or ⚠ for each one. A holiday with no devices answers "No devices configured" with a warning, never "done".

**Confirmation.** Bulk actions ask first when they touch at least `confirm_threshold` entities. Some things ask regardless of the threshold: any `script.*` or `input_button.*` device or revert script (their effect cannot be read from the entity id; a script or button press can run any automation), and every holiday that arrived through import. `switch.*` and `scene.*` follow the threshold only. A launcher `tap_action` of activate, revert or music cannot skip a needed confirmation: it opens the popup instead. Results of a direct `tap_action` (and errors such as an unknown holiday id) show in a message under the launcher.

**Snapshot scope.** `media_player` entities are never part of the snapshot, so speakers keep whatever volume Activate set. Revert stops them (`stop_music`) but does not restore volume or the previous queue: a scene restore cannot put a Music Assistant queue back. This is a deliberate decision, covered by tests.

**Lost snapshot.** The snapshot is a temporary scene. A Home Assistant restart or scene reload removes it, and the card cannot keep it anywhere else (it has no storage). Two cases, both explicit:

- *Revert after the snapshot is gone:* the card changes nothing, does not stop the music, and says so in plain words. (The generated revert automation raises a persistent notification instead.)
- *Activate again after a restart:* if there is no snapshot but every light, switch and boolean this holiday would set already looks like the holiday (on/off, and colour, brightness and effect within a tolerance), the card changes nothing and asks. The message says that continuing records the current look as "normal", so **Revert will NOT be able to restore your real normal lights**. **Keep current as normal** goes ahead and takes the snapshot of what you see; **Cancel** does nothing. A single launcher tap never decides this: it opens the popup. The check can be wrong in both directions (lights that are normally on and look the same as the holiday ask one extra question; a holiday look you changed by hand is not recognised), which is why it only ever asks and never blocks. Not verified against real lights.

**One action at a time.** Each holiday has an in-flight lock: a double tap, Enter twice, or two panels pressing Activate in the same moment send one `scene.create`; the extra request is ignored and says so. Home Assistant publishes a scene's state a moment after the call returns, so for 15 seconds after the card's own successful `scene.create` or `scene.delete` it trusts what it just did over `hass.states`: a second Activate does not snapshot the holiday look, and a second Revert says it was already reverted. After those 15 seconds `hass.states` wins again, so a restart is noticed.

## 🎉 Built-in holidays and options

| Holiday | Default window | Emoji |
|---|---|---|
| Halloween | Oct 1 – Oct 31 | 🎃 |
| Christmas | Dec 1 – Dec 26 | 🎄 |
| Valentine's Day | Feb 7 – Feb 14 | 💘 |
| St. Patrick's Day | Mar 10 – Mar 17 | ☘️ |
| Easter | 7 days before to 1 day after Easter Sunday | 🐰 |
| Canada Day | Jun 24 – Jul 1 | 🍁 |
| Thanksgiving (Canada) | 7 days before the second Monday of October, to that Monday | 🦃 |

| Option (per holiday) | Values | Notes |
|---|---|---|
| `enabled` | true / false | |
| `window` | `{start, end}` as MM-DD | Overrides the default; Easter and Thanksgiving keep their moveable rule |
| `devices[].behavior` | `on`, `off`, `none`, `scene` | `color`, `brightness`, `effect` apply to lights with `on` |
| `speakers[]` | `entity`, `volume`, `shuffle` | `media_player` entities only |
| `playlist` | `uri`, `name` | Provider-style `provider://type/id` only; web URLs and ids with braces are refused |
| `music_on_activate` | true / false | Hold always adds music |
| `revert.mode` | `snapshot`, `script`, `none` | |
| `revert.stop_music` | true / false | Default true |
| `imported` | true | Set by import. The holiday always asks for confirmation until you press *I have reviewed this holiday* in the editor (or delete the key) |

**Gestures on a holiday name:** tap = activate, hold = activate plus music, double-tap = revert. The ⓘ icon in the popup shows the same hint.

**Music Assistant in the editor:** pick the Music Assistant instance, press *Load playlists*, choose one per holiday. The instance list comes from the websocket command `config_entries/get`, which may be limited to administrators (not verified). If you are a non-admin user, or the list is empty, paste the Music Assistant config entry id into the text field by hand. It is the same value as `music_assistant_entry` in the YAML.

**Time zones.** The *In season* / *Off season* badge and the launcher summary use the clock of the browser that shows the dashboard. The generated automations use Home Assistant's own time zone (`now()`). If the two differ, the badge and the automation can disagree for a few hours around midnight.

**Overlapping windows.** Windows are independent. In rare years two windows can overlap (Easter can start while St. Patrick's Day is still running). A device listed in both holidays is then switched by whichever is activated last, and each holiday takes its own snapshot of it. Give overlapping holidays different devices, or accept that they share them. Revert the most recently activated holiday first; the generated automations do this by themselves (see *Several holidays that start the same day* below).

## 🦇 Easter eggs

Tap a holiday's emoji in the popup, or use the card action `seasonal-hub.egg`.

| Holiday | Effect |
|---|---|
| 🎄 Christmas | Soft snow (heavier when the weather entity says `snowy` or `snowy-rainy`) and Santa crossing the screen |
| 🎃 Halloween | Bats and ghosts |
| 💘 Valentine's Day | Rising hearts |
| ☘️ St. Patrick's Day | Falling clovers |
| 🐰 Easter | Hopping bunny and falling eggs |
| 🍁 Canada Day | Maple leaves and fireworks |
| 🦃 Thanksgiving | Falling autumn leaves |
| Custom | Confetti using your emoji |

One shared canvas for the whole page: click-through, paused while the tab is hidden, capped at 150 particles, off with `prefers-reduced-motion`, removed when the card disconnects.

Trigger it from a dashboard button:

```yaml
type: button
name: Snow
tap_action:
  action: fire-dom-event
  seasonal-hub.egg: christmas
```

The card also listens for a `seasonal-hub.egg` window event with `detail: { holiday: "christmas" }`. Window events are handled once per page: with several cards on a page, the first card that knows the holiday plays it. As a launcher action, use `tap_action: { action: seasonal-hub.egg, holiday: halloween }` in the card's own config.

## 💾 Saving, export and import

There is no backend. Your configuration is the card config, stored by your dashboard. **Export JSON** (popup or editor) gives a portable copy of the holidays, title, weather entity and Music Assistant entry. It leaves out your launcher `tap_action` and `confirm_threshold`.

**Import JSON** (editor) accepts only a Seasonal Hub export, at most 64 KB, and rebuilds it field by field so unknown or unsafe values are dropped. Importing takes two steps: the editor first lists every entity the file would touch (scripts and button presses are called out), and nothing changes until you press **Apply import**. Import replaces only the holidays. Your title, weather entity, Music Assistant entry, `tap_action` and `confirm_threshold` are never taken from a file, so a shared config cannot add a one-tap action or switch confirmations off. Imported holidays are marked `imported: true` and always ask for confirmation.

## ⏰ Automatic activation needs an automation

> [!WARNING]
> A dashboard card runs only while a browser has it open, and it has no backend. It **cannot** switch your house on a date by itself.

Use **Copy automation** in the popup (or *Show automation YAML* in the editor). It generates **three** automations per holiday. Paste **all three** into `automations.yaml` or into the UI via *Edit in YAML*:

| Automation | Job |
|---|---|
| `... - activate` | Runs during the season until it has succeeded once. Takes the snapshot, then switches devices and starts music. |
| `... - season marker` | Does nothing but record, by its own run time, that this season was activated. Do not edit or disable it. |
| `... - revert` | Runs after the season. Restores the snapshot, retrying until it works or the next season starts. |

**Why a marker.** The snapshot scene lives in memory and a Home Assistant restart removes it, so the snapshot cannot say "this season was already activated". The marker's run time can: Home Assistant restores `last_triggered` after a restart. Activate fires an event only AFTER the snapshot really exists, and the marker is triggered by that event. So a failed activation never uses up the season's guard, and a restart in the middle of a season does not make Activate run again over lights that already look like the holiday.

- **Triggers.** Each automation runs at 07:00 (offset, see below), on Home Assistant start, and hourly at minute 37. The conditions are a date window plus the guards above, so extra triggers do nothing once the job is done.
- **Failed snapshot.** `scene.create` is followed by a check. If the scene is not there, a persistent notification says no light was changed, the run stops with an error, and the next hourly trigger tries again. (`scene.create` can also finish without creating anything, and without an error, when every snapshot entity is missing.)
- **Revert retries until it succeeds.** The revert guard stays open while the snapshot exists. It restores, then deletes the snapshot only if the scene reports it was activated (`states('scene.x')` is no longer `unknown`). If the restore did not happen, a notification says so and the next trigger retries.
- **No 7-day cap.** A revert window runs from the day after the season until the day before the NEXT season starts (for the last baked-in season: 365 days). A Home Assistant that was down for weeks still reverts.
- **Lost snapshot.** If the snapshot is gone (restart or scene reload during the season), revert cannot restore anything. It sends one persistent notification, leaves the music alone, and says to set the lights by hand. If you already pressed Revert on the card, that notification is a false alarm (the automation cannot tell the two apart).
- **Several holidays that start the same day** (Halloween and Canadian Thanksgiving both start on 1 October in 2029, and custom ones can too): each holiday has its own snapshot scene, and the generated times are staggered by the holiday's position in the card config: activation runs `n` minutes after the first holiday (and `n` x 20 seconds later after a Home Assistant start or the hourly retry), and revert runs in the OPPOSITE order, so the holiday that switched a shared device last gives it back first. Reverting overlapping holidays in the wrong order leaves the first holiday's look behind (a test shows it). The card does not force an order for button presses: revert the most recently activated holiday first.
- **Music.** Per speaker, volume, play and shuffle run as one sequence, and all speakers run in `parallel`. A play with a shuffle after it has no `continue_on_error`, so a failed play skips only ITS shuffle, as in the card. Music is the last step, after the marker event.
- Season dates are written in for the next five years (Easter and Thanksgiving move), plus a season that is still running or not yet reverted when you generate (a window that wraps the new year, generated in January). Regenerate occasionally.
- The snapshot scene is temporary: a scene reload or HA restart removes it.
- The automation and the card share one snapshot scene id per holiday. The generated activate adopts a snapshot the card made (and marks the season), and never overwrites one.
- Dates use Home Assistant's time zone.

**What was checked in the Home Assistant docs (read 2026-11-29):** the `homeassistant` trigger, `time_pattern` (`minutes: "37"` means second 0 of minute 37 of every hour), `if`/`then`/`else`, `condition` as an action, `stop` with `error: true`, `parallel` ("if one action fails, the other actions keep running"), the manual `event` action and the `event` trigger, trigger ids, `enabled` as a template, `this.attributes.last_triggered`, and `persistent_notification.create`.

**`continue_on_error`.** The docs say it continues after a failed step, does not ignore errors in the configuration "such as a broken template", and that an action whose target does not exist does not fail anyway. They do **not** say what happens when the action itself is missing (for example Music Assistant is not installed, so `music_assistant.play_media` is not a registered action). That is unconfirmed. The generated YAML does not depend on the answer: music is last, speakers are separate `parallel` branches, and a step that must stop its chain simply has no `continue_on_error`.

`states('scene.x')` cannot test whether a scene exists: it returns `unknown` both for a missing entity and for a scene that was never activated, which is what `scene.create` makes. So the existence checks iterate `states.scene` (documented on the `states` template page). **None of it has run in a live Home Assistant.** Not verified: finding the marker with `states.automation | selectattr('attributes.id', ...)`, `last_triggered` being a datetime inside templates, that a scene's state changes from `unknown` after `scene.turn_on`, and the exact Jinja filter behaviour. Open the generated automations in the UI and run them by hand once before relying on them.

## 🔒 Security notes

- Config and entity text only enters the page through `textContent` and DOM APIs. No `innerHTML`, no `eval`, no dynamic code.
- **Template injection.** Home Assistant renders `{{ }}`, `{% %}` and `{# #}` inside action data and automation text. Braces are removed from every user string that can reach a service call or generated YAML (holiday and playlist names, emoji, light effects, title), a playlist id that contains one is refused, the plan builders skip such values, the executor blocks any step with a brace in its data, and the YAML generator refuses them as a last line. The only braces in the generated YAML are the card's own templates.
- **Text is cut by code points**, never in the middle of an emoji, and unpaired surrogates are removed, so a long name cannot produce a broken UTF-16 string in the config, the export or the YAML.
- Text from config and import has control characters, C1 controls (U+0080 to U+009F, including U+0085), U+2028, U+2029 and bidirectional override characters removed, and the YAML emitter escapes them again, so a name cannot add lines or comments to generated YAML.
- No network access except the Home Assistant connection the card is given. There are no URLs in the code outside comments (a test checks this).
- Service allowlist, entity caps, confirmation before bulk actions (always for scripts, buttons and imported holidays), size-limited and sanitised imports that need an explicit Apply.
- Nothing stores secrets or tokens. The card keeps no browser storage.

## 🧪 Status: what is untested

Covered by `bun test` (happy-dom plus a mocked `hass` whose state changes arrive AFTER the service call returns, with a configurable delay, so double taps, two panels and restarts can be tested; `hass.restart()` removes the dynamic scenes while the lights keep their state): date windows, config validation, plan building, per-device failure isolation, allowlist, activate then revert end to end (checking what the lights really end up as), repeated and simultaneous activate, restart and lost snapshot, automation YAML shape (parsed with a YAML parser), overlay engine behaviour, popup keyboard, focus, inert page and back-button handling, gestures, editor merging and import preview, and workflow and lockfile hygiene. Colour contrast is computed from the fallback colours in the stylesheet (every text and background pair is at least 4.5:1); it has not been checked against real Home Assistant themes.

**Not verified in a live Home Assistant:**

- The visual result: layout, theming, canvas drawing, emoji rendering, phone touch behaviour, screen reader output, the sections-view size.
- The page being made inert behind the popup, and the back-button handling (`history.pushState` plus `popstate`). They follow the web platform rules but were not seen in a browser, the Home Assistant app or the companion app, and Home Assistant's router may react to the extra history entry.
- The websocket calls used to get service responses and list entries (`call_service` with `return_response`, and `config_entries/get`), including whether the latter is limited to administrators. Music Assistant action fields were read from the official docs; the transport was not exercised.
- The generated automations (see above), in particular the marker lookup, the retry triggers, the `parallel` music branches, the staggered times, and what `continue_on_error` does for a missing action.
- The "already looks activated" check after a restart (colour and brightness tolerances against real lights), and the 15-second stale-state window against real Home Assistant timing.
- `scene.delete` (used to discard the snapshot), `media_player.shuffle_set` on Music Assistant players, and `light.turn_on` effects on real hardware.
- Shuffle: `music_assistant.play_media` has no shuffle field (docs read 2026-11-29: `media_id`, `media_type`, `enqueue` with values `play`, `replace`, `next`, `replace_next`, `add`, `radio_mode`, ...). Shuffle is therefore a separate `media_player.shuffle_set` after the play call. Whether Music Assistant applies it to the freshly replaced queue is unconfirmed.
- `fire-dom-event` delivering `ll-custom` to the card.
- The minimum Home Assistant version.
- The CI workflows have never run on GitHub.

Docs consulted (2026-11-29): [Music Assistant integration](https://www.home-assistant.io/integrations/music_assistant/), [`music_assistant.play_media`](https://www.home-assistant.io/actions/music_assistant.play_media/), [`music_assistant.get_library`](https://www.home-assistant.io/actions/music_assistant.get_library/), [Scene integration](https://www.home-assistant.io/integrations/scene/), [automation templating (`this`)](https://www.home-assistant.io/docs/automation/templating/), [`states` template function](https://www.home-assistant.io/template-functions/states/), [HACS plugin requirements](https://hacs.xyz/docs/publish/plugin/), [HACS general requirements](https://hacs.xyz/docs/publish/include/), [building blocks: parallel](https://www.home-assistant.io/building-blocks/parallel/), [building blocks: stop](https://www.home-assistant.io/building-blocks/stop/), [`event` action](https://www.home-assistant.io/actions/event/), [time pattern trigger](https://www.home-assistant.io/triggers/time_pattern/), [continuing after an action fails](https://www.home-assistant.io/docs/automation/editor/#continuing-after-an-action-fails), [custom card API (`getGridOptions`)](https://developers.home-assistant.io/docs/frontend/custom-ui/custom-card/).

## 🚀 Before you publish

Checklist for the repository owner. None of it has been done.

1. **Create the public repository from a clean single-commit export**, not by pushing this history. The existing commit messages carry a private session link. Export the working tree without `.git`, run `git init`, make one commit with an author identity you are happy to publish, and push that. A force-push does not remove old commits on GitHub, so do this before the first push.
2. **Name the repository `seasonal-hub-card`.** HACS needs a `.js` file in `dist/` (or the root) named like the repository, and `hacs.json` says `seasonal-hub-card.js`.
3. **Set the GitHub repository description and topics.** The HACS validation checks that the repository has a description, has issues enabled and has topics defined (per the HACS publishing docs). Suggested topics: `home-assistant`, `hacs`, `lovelace`, `dashboard`, `custom-card`.
4. **`hacs.json`**: `name` (required) and `filename` are documented. Other keys such as `render_readme` or `homeassistant` are not used because they could not be verified; add them only after checking the HACS docs.
5. **Replace `OWNER`** in the Install section with the real account name.
6. **Tag and release.** The tag must equal the version in `package.json` (`v0.1.0` for `0.1.0`); the release workflow refuses anything else. The workflows have never run on GitHub.
7. **Open the generated automations in a real Home Assistant** and run them once by hand. Take screenshots and replace the placeholders above.
8. Run a privacy scan over the working tree before the first push.

## 🛠️ Development

```sh
bun install
bun run typecheck
bun test
bun run build   # writes dist/seasonal-hub-card.js, commit it
```

**dist and CI.** The committed `dist/seasonal-hub-card.js` is what a release attaches. CI rebuilds it on Linux and uploads the result as the `dist-linux` artifact, and only warns if it differs from the committed file: a hard byte comparison was not added because it is unconfirmed that `bun build --minify` writes identical bytes on every OS (it was only built on Windows; line endings in the sources could matter).

---

[Screenshots](#-screenshots) · [Requirements](#-requirements) · [Install](#-install-with-hacs) · [Configuration](#-configuration) · [Holidays](#-built-in-holidays-and-options) · [Easter eggs](#-easter-eggs) · [Automation](#-automatic-activation-needs-an-automation) · [Security](#-security-notes) · [Status](#-status-what-is-untested) · [Before you publish](#-before-you-publish) · [Development](#-development)
