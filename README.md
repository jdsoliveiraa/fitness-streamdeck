# FitDeck

Stream Deck plugin to control a FITFIU treadmill via Bluetooth Low Energy.

Built for [Stream Deck Plus](https://www.elgato.com/stream-deck-plus) (keys + dials), but the key-based actions work on any Stream Deck model. macOS only.

## Features

**Keys**
- Start / Stop — tap to start, pause, or resume; hold 2s to stop
- Speed Up / Speed Down (configurable step size)
- Status Display with live metrics (speed, distance, time, calories); press to connect, press again with the belt stopped to release the treadmill
- Workout key with progress tracking

**Dials (Stream Deck Plus)**
- Speed Dial — rotate to adjust speed, push to start/pause/resume (hold 2s to stop), touch display shows live stats with auto-focus on speed changes
- Status Dial — live metrics, push to start/pause/resume (hold 2s to stop)
- Workout Dial — browse and start workout plans, track progress with live bar; during a workout push to pause/resume (hold 2s to stop)
- Goal Mode — set a distance, time, or calorie target directly from the dial and track progress without a preset speed

**Workouts**
- Predefined plans (Quick Walk, Brisk Walk, Fat Burn, 5K Run, 100 Cal Burn)
- Custom plans via the property inspector (goal type, target, speed, incline)
- Goal-only mode: set a target, auto-start the treadmill, control speed manually
- Auto-stop when the goal is reached, with a completion summary screen
- Pause keeps the workout and session totals; stopping the treadmill ends the workout

**Pause / Resume**

FITFIU treadmills have no native pause over BLE (the FitShow pause command is ignored and the FTMS pause acts as a stop), so FitDeck emulates it: pausing stops the belt and keeps the session's time, distance, and calories; resuming restarts the belt, restores the previous speed, and keeps counting from where you left off. Starting the belt from the treadmill's remote while paused also resumes.

**Connection**

The treadmill accepts one Bluetooth connection at a time, so FitDeck only holds it while you use it. That leaves it free for a watch or phone app.

- Showing keys, starting Stream Deck, waking the Mac or turning Bluetooth on never connects.
- Pressing a key or dial, or tapping a dial's touch screen, does. Start/Stop and the speed and status dials also start the belt if it is stopped; if it is already running, that first press only shows it. Workout keys and dials connect, then start the workout. Speed and status keys only connect. Browsing workouts and turning dials don't connect.
- Connecting takes up to 30 seconds, so the belt can start that long after the press. Press the same key again to cancel.
- The treadmill is released after 60 seconds with the belt stopped, or after 10 minutes paused, which also ends the session. To release it at once, press the Status Display key while the belt is stopped.
- If the connection drops while running or paused, FitDeck retries for 60 seconds and keeps the session totals. If that fails, the session ends.
- When Stream Deck quits, the helper releases the treadmill and exits within about 10 seconds.

**Watch (foot pod)**

With the Foot Pod key on, the Mac appears to a watch as a Bluetooth foot pod named `FitDeck Pod` while the treadmill is connected. The watch's own Treadmill activity then uses the belt's speed and distance, and its Auto Pause follows FitDeck's pause and resume.

- Setup, once: turn the key on, connect the treadmill, then add a foot pod in the watch's sensor settings, use it for speed and distance, and turn on Auto Pause for the Treadmill activity.
- You still start and save the activity on the watch.
- The key can't be switched while the belt runs or is paused. FitDeck remembers the choice.
- With the key on, the treadmill is released after 10 minutes with the belt stopped instead of 60 seconds.
- The treadmill doesn't measure cadence, so 0 is sent unless you choose a cadence profile in the key's settings: your steps per minute at a few speeds, such as `5:110, 6:120, 10:170`. The watch then records that estimate. It doesn't change your daily steps.
- A watch app that connects to the treadmill itself, such as Garmill, can't be used at the same time.

## Requirements

- macOS 10.15+
- Stream Deck 6.9+ with [Stream Deck SDK](https://developer.elgato.com/documentation/stream-deck/)
- Node.js 20
- Xcode Command Line Tools (`xcode-select --install`), only for the foot pod
- A BLE treadmill using the FitShow protocol (service UUID `fff0`)
  - Tested with FITFIU MC-200

## Installation

```bash
git clone https://github.com/jdsoliveiraa/fitness-streamdeck.git
cd fitness-streamdeck
npm install
npm run build
streamdeck link com.jdsoliveiraa.fitdeck.sdPlugin
```

Then restart Stream Deck. The plugin appears under the **FitDeck** category.

## Architecture

```
Stream Deck app
    |
    v
SD Plugin (Node.js)  <-- keys/dials/actions
    |
    | Unix socket (/tmp/fitdeck-ble.sock)
    | JSON lines protocol
    v
BLE Helper (.app bundle)  <-- has Bluetooth TCC permission
    |
    | @abandonware/noble
    v
Treadmill (BLE, FitShow protocol)
```

The BLE helper runs as a separate macOS `.app` bundle because Stream Deck plugins don't get Bluetooth permission through TCC. The helper is generated at build time by a Rollup plugin and communicates with the main plugin over a Unix socket using newline-delimited JSON.

The plugin decides when to connect and release (`treadmill-service.ts`, `release-policy.ts`). The helper only follows its `connect` and `release` commands and never reconnects by itself. For the foot pod it runs a small Swift program (`foot-pod.mjs`, `foot-pod.swift`), because noble can only connect to devices, not be one.

## Development

```bash
npm run dev      # link + watch mode with auto-restart
npm run build    # one-shot build
npm run watch    # watch without linking
npm test         # tests with a fake treadmill, no Bluetooth needed
```

### Project structure

```
src/
  actions/         # Stream Deck action handlers (keys + dials)
  services/        # TreadmillService (IPC client), WorkoutManager
  util/            # SVG renderers for dial touch displays and key images
  types.ts         # Shared type definitions
  plugin.ts        # Entry point
test/              # node --test, with a fake noble and treadmill

com.jdsoliveiraa.fitdeck.sdPlugin/
  ble-helper/      # BLE helper: socket server (ble-server.mjs), connection logic (ble-link.mjs) + generated .app
  layouts/         # Touch display layout definitions
  ui/              # Property inspector HTML
  imgs/            # Action and plugin icons
  manifest.json    # Stream Deck plugin manifest
```

## License

[MIT](LICENSE)
