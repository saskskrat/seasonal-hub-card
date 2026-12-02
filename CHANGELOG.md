# Changelog

## 0.14.0

- **Every holiday has a colour, and you can change it.** Each holiday editor has a **Colour** picker with **Reset to the default colour**. The built-in holidays keep the colours the card always used (Christmas red, Halloween orange and so on), and a holiday you add yourself gets a default colour too, so none is colourless. The colour is the icon circle on the card, and the background in holiday colour mode, where the text still reaches a 7:1 contrast ratio.
- Colours are accepted only as six hex digits. Anything else in saved or imported settings is replaced by the holiday's default.
- The app now publishes each holiday's colour with its other details, and the card reads it from there. An older app without it still works: built-in holidays use their own colour.

## 0.13.0

- **Card colour: system or holiday.** A card can keep your theme's colour (the default) or use the holiday's own colour as its background. The text is white or near black, whichever reads better, and if a colour is too close to the text for comfort the background is nudged until the text reaches a 7:1 contrast ratio (WCAG AAA). Set it with `color_mode: holiday` on the card, or choose **Card colour** when adding a card from *Dashboard cards*. A holiday without a colour of its own keeps the system colour.
- **Fixed: a full-width card in a whole-dashboard section covered only half of it.** A section that spans two columns has a grid twice as wide, so a card sized as 12 columns filled half of it. Full width now means "full", which fills the row in any section.
- The panel now says when a new section will push the others over (it takes a column of its own), and that a whole-dashboard section sits above or below them.

## 0.12.0

- **Remove a card from the admin panel.** *Dashboard cards* now lists every Seasonal Hub card on your dashboards (which dashboard, view and section) with a **Remove** button that asks once. The dashboard is saved first and **Undo the last change** puts it back, for a removal as well as an add. A card edited or moved since the list was made is never removed by mistake, and a section that held only that card (and was made by this app) goes with it. Cards inside stacks are not listed.

## 0.11.1

- **Fixed: "Full width" only filled one column on a wide screen.** A card's width is measured inside its section, and a dashboard usually has several sections side by side. There is now a **New section across the whole dashboard** choice in *In*, which makes a section that spans every column of the view with the card full width inside it. The width choices are now named for what they are: a share of the section.

## 0.11.0

- **Choose where a card goes when you add it to a dashboard.** In *Dashboard cards*, pick the position (top or bottom), and in a sections view the section (or a new section of its own) and the width: full width, half, a third or a quarter. Left alone it still goes to the bottom of the last section at the card's own size. At the top of a section the card goes below the section's heading. Other view types have no sections or widths, so only the position is offered there. Undo still puts the dashboard back exactly.

## 0.10.1

- **Fixed: tapping a holiday card did nothing on a touch screen.** A touch screen reports the finger leaving right after it lifts, and the card took that as a press that slid away and dropped the tap. Tap, press and hold, and double-tap now work on a tablet.
- Touch screens no longer show the hover tooltip. The ⓘ button explains the gestures there. The Activate, Revert and music buttons live in the ⓘ panel, as in the original card.

## 0.10.0

- **Choose who can run holidays from a card.** A new section at the bottom of *Main settings* sets it: **Admins only** (what it was), **Anyone signed in to Home Assistant** (good for a tablet or family account), or **Anyone who knows a password**. The panel and every setting stay admin-only.
- **A simple password, easy to change.** Any password works, with no rules. Set it, change it or remove it in the same section. The app keeps only a scrambled key, never the password. The card asks once per page load, and sends a proof built from the password and a one-time number, so the password never travels or lands in Home Assistant's history. Five wrong tries pause it for a minute. It keeps guests and kids out; it is not strong security.
- **How it works:** Home Assistant lets only admins fire an event, so when you choose Anyone or Password the app creates a small script, `script.seasonal_hub_run`, that anyone signed in can call. The script only forwards the request to the app, which decides. Going back to Admins only removes the script.
- Cards show the app's answer ("Wrong password.", "Christmas: activate done") instead of just "sent".
- Fixed: the hover tooltip no longer overlaps the open ⓘ help panel.
- The release workflow now runs the same test script as CI.

## 0.9.0 (release candidate)

- **README rewritten around the app:** a short pitch, a four-step quick start with the real repository address, and an honest list of what has not been checked. The original standalone card's documentation moved to `docs/standalone-card.md`.
- **Accessibility:** the card's ⓘ button is a 34px target, the panel's tab bar has proper tab and tab-panel roles and works with the arrow keys, and focused tiles get a clear outline.
- **Store details:** the repository address and maintainer are set, and the changelog ships with the app.
- Fixed stale text in the changelog and app guide.

## 0.5.1

- **Back to the original look:** the holiday card is the round-icon tile again ("Christmas is coming!", "Tap to light up the house") with the small ⓘ in the corner for help and the extra buttons. The gestures are the original ones: tap lights up, press and hold adds the music, double-tap puts things back.
- **Christmas easter egg and snow are the animated code version again:** white snowfall drawn as dots (it was coming out black) and Santa's sleigh with two reindeer, the lead one with a glowing nose, drawn in code instead of emoji. On December 24 and 25 Santa also flies by on his own every minute or two.

## 0.5.0

- **Current holiday card:** one dynamic card that shows whichever holiday is in season and is gone from the dashboard when none is (`current: true`, hidden through a `numeric_state` visibility rule on `sensor.seasonal_hub`). It is the first and recommended card on the Dashboard cards tab.
- **Tap, hold and double tap** (the defaults were replaced in 0.5.1): reassign with `tap_action`, `hold_action` and `double_tap_action`; actions can only be toggle, activate, revert, music, egg, navigate or none, never a device or service. Keyboard and screen-reader users get a tap through the normal click, and the Activate, Revert, music and easter egg buttons stay.
- **Tooltips:** hover or focus a holiday to see what each gesture does and the last result. `tooltips: false` removes them.
- **Per-holiday cards are marked "v1, older method"** in the panel and point to the current holiday card. They keep working and get the same gestures and tooltips.

## 0.4.0

- **Ambience:** falling snow while Christmas is in season and falling leaves through September to November, on any dashboard that shows a Seasonal Hub app card. Gentle by design (a few flakes a second, capped, paused when the tab is hidden, off for reduced motion). Two switches in Main settings; a card can opt out with `ambience: false`. The existing easter egg buttons still work and the ambient effect carries on after them.

## 0.3.1

- **The dashboard picker starts where you already are:** it remembers the dashboard and view you used last, and before that uses the dashboard you set as your own default in Home Assistant, instead of always starting on the Overview.

## 0.3.0

- **Holiday look:** each holiday has a preset colour, brightness and effect names (Christmas red, Halloween orange, and so on), editable per holiday. A device set to "Holiday look", now the default for a new device, gets the look that suits that holiday and that light: a matching effect if the light offers one, otherwise the colour; plain on/off lights are just turned on. Anything set on the device itself wins.
- **Discovery:** the panel reads each light's colour modes and effect list from Home Assistant, offers only effects the light really has, shows which lights match the holiday, and suggests scenes named for it. No extra add-on is needed.
- **Add to a dashboard:** a button on the Dashboard cards tab adds the launcher or a holiday card to the dashboard and view you choose. It saves the old dashboard first, refuses duplicates and panel views, and Undo restores it unless the dashboard changed since.

## 0.2.0

- **Seasonal Hub app** (`app/`): a Home Assistant app with an admin-only sidebar panel (ingress), a TypeScript/Bun backend that activates and reverts holidays by the calendar, snapshots kept on disk so a restart cannot lose the way back, and published `sensor.seasonal_hub` plus one in-season binary sensor per holiday.
- **Main settings plus per-holiday overrides:** set devices, music and the way things are put back once, and let any holiday override a section (devices, music, or revert) on its own. A configuration made before this keeps behaving the same.
- **Fix:** the device pickers in the panel now use a searchable list of their own (type to filter by name or id, click to choose) instead of the browser dropdown, which would not open for devices.
- **Fix:** the panel could not open a holiday that had a device configured (a read-only DOM property was assigned). It now opens every holiday.
- **Fix:** "Try it now" out of season is no longer undone by the calendar within a minute; it stays until you revert it. The cards now update right after a run.
- **Panel:** playlist search.
- **App cards** (`custom:seasonal-hub-app-card`): a launcher card and per-holiday cards that hide themselves off season. They only send the app a command event and call no device services.
- The panel lists your real lights, switches, scenes and speakers, loads Music Assistant playlists, and generates copy-paste card snippets.
- Verified live: install from the app store, activate and revert of one light with an exact before-and-after match. Not yet seen in a browser: the panel and the cards.

## 0.1.0

- Initial release.
- Launcher card plus popup: Esc closes, focus is trapped, the page behind it is inert and does not scroll, the back button closes it, text and button colours are at least 4.5:1 by calculation. Not yet seen on a phone or in a live dashboard.
- Seven built-in holidays with default date windows, plus custom holidays.
- Per-holiday devices, speakers, Music Assistant playlist, snapshot or script revert.
- Overlay easter eggs for every holiday on one shared canvas engine. Window events are handled once per page.
- Visual editor that keeps unknown keys and does not expand defaults, JSON export/import, per-holiday automation YAML generator.
- Import shows every entity it would touch and needs an explicit Apply. It never takes `tap_action` or `confirm_threshold` from a file, and imported holidays always ask for confirmation. Scripts and buttons always ask for confirmation.
- Revert checks the snapshot before it stops music and says plainly when the snapshot was lost. Activate and revert with no devices say "No devices configured".
- `media_player` entities are not part of the snapshot. Shuffle is sent only after a successful play.
- Generated automations catch up after Home Assistant was down (date window, `homeassistant` start trigger, once per season), never overwrite an existing snapshot, and stop if the snapshot step fails.
- Control, C1, line and paragraph separator characters are removed from names and escaped in generated YAML.
- `getGridOptions` for the sections view. Launcher `tap_action` results and errors are shown under the card.
- CI: pinned actions and bun version, `main` plus pull requests only, split read-only build job and write-only release job, tag must equal the `package.json` version.
- Round two (red-team findings):
  - A snapshot lost to a Home Assistant restart can no longer strand the lights silently: Activate over lights that already look like the holiday asks first ("Keep current as normal" or Cancel) and says Revert will not be able to restore normal lights.
  - One action at a time per holiday, and the plan trusts its own recent create/delete over stale `hass.states` for 15 seconds: double taps, Enter twice and two panels send one `scene.create`.
  - Generated YAML is now three automations per holiday (activate, season marker, revert). The activate guard is the marker, so a failed snapshot is reported with a persistent notification and retried (hourly) instead of using up the season; revert retries until it succeeds and its window lasts until the next season (the 7-day cap is gone); a lost snapshot is reported once.
  - Generated music runs per speaker in `parallel` sequences, so a failed play skips only its own shuffle (parity with the card). Generating in January includes a season that wraps the new year. Holidays that start the same day are staggered by their position in the config, and revert runs in the opposite order.
  - Escape and the Tab trap work on the document while a panel is open (they stopped after Confirm removed the focused button), focus returns to the holiday name after Confirm, and only the newest of several panels answers Escape.
  - The page lock (inert, aria-hidden, scroll) is reference counted: closing two panels in either order restores the page.
  - The visual editor keeps what the card ignores (invalid-id and over-limit holidays, rejected devices, unknown keys inside devices, speakers, playlist, revert, window) and shows a warning box that lists it.
  - Braces (`{{`, `{%`, `{#`) are removed from user text that reaches a service call or generated YAML; playlist ids with braces are refused.
  - Names, emoji and effects are cut by code points and lone surrogates are removed.
  - CI builds dist on Linux and uploads it as an artifact (informational diff only); the committed dist stays the release asset.
  - Tests: the mock `hass` applies state changes after the call returns (configurable delay, `restart()`, `settle()`), and several weak tests were replaced by ones that fail on a plausible regression.
- Not yet tested against a live Home Assistant.
