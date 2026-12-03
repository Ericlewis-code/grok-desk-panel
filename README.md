# Grok Desk Panel

A starter backend and 800×480 panel page for running **Little Electro**, Electro's Grok-powered desk-panel sidekick, on a discontinued Spotify Car Thing. The Car Thing is only the screen, knob, buttons, and microphones. Your main PC holds the API key and does the work.

This repo is the PC side: a small FastAPI server and a kiosk page. After you flash a Linux kiosk image, the Car Thing opens that page full screen.

The assistant's name on the panel is **Little Electro** (Electro's desk-panel sidekick). **Electro** is the bigger assistant it can message. There are no Grok or xAI logos in the UI.

Suggested GitHub home (create the empty repo yourself before pushing): [github.com/Ericlewis-code/grok-desk-panel](https://github.com/Ericlewis-code/grok-desk-panel).

## What's in here

| Path | Role |
| --- | --- |
| `server.py` | FastAPI app: `GET /` serves the panel, `POST /ask` answers questions, `POST /voice` transcribes audio, `GET /keytest.html` is a key-code helper |
| `static/panel.html` | 800×480 desk panel (clock, tap-to-talk, answers, home) |
| `static/input.js` | Knob, preset, and back-button mapping (edit `KEYMAP` at the top after you test) |
| `static/keytest.html` | Shows raw key and wheel codes from the Car Thing |
| `.env.example` | `XAI_API_KEY`, `XAI_MODEL`, `PANEL_TOKEN` — copy to `.env` on the PC only |
| `run_server.bat` / `run_server.ps1` | Create a venv, install requirements, start the server on port 8443 |
| `scripts/start-panel.ps1` | Start the server and the SSH reverse tunnel if they are not already running |
| `scripts/carthing-kiosk-env.ps1` | From the PC, write the quoted kiosk URL and mic flags on the device and restart the kiosk |
| `scripts/carthing-kiosk-env.sh` | The same override, meant to be run as root on the Car Thing |
| `image/FLASH-README.txt` | Hashes and notes for the local flash zips (the zips themselves are not in git) |

If `XAI_API_KEY` is unset, `/ask` returns canned demo answers. If it is set, the server calls the xAI Chat Completions API at `https://api.x.ai/v1/chat/completions` (OpenAI-compatible; see [the current docs](https://docs.x.ai)). The key never goes in the page, the APK, or the Car Thing.

`POST /voice` uses **faster-whisper** when that package is installed in the venv, with the `small.en` model on CPU (`int8`). Otherwise it returns a clear `speech-to-text not set up yet` message. Install it with `.\.venv\Scripts\python -m pip install faster-whisper` inside the project folder, then restart the server.

## Daily start (working setup as of 3 December 2026)

This is the path that actually worked on Eric-PC with the Car Thing on USB.

1. Plug the Car Thing into the PC over USB and wait for the USB network. The device is `10.42.1.234`; the PC is `10.42.1.235` on that link (the exact `10.42.1.x` values can change with the gadget subnet).
2. Open the project from the **full path** `C:\Users\Eric\Documents\grok-desk-panel`. Paste that into File Explorer's address bar. On this PC the Documents shortcut opens the OneDrive Documents folder, where the project is not.
3. Put your key in `.env` if you want live answers (copy `.env.example` first if needed):

   ```
   XAI_API_KEY=
   XAI_MODEL=grok-4.7
   ```

   Leave `XAI_API_KEY` blank for demo mode. Restart the server after you change `.env`.
4. Start the server and the tunnel. Either double-click `run_server.bat` and, in a second window, run the `ssh` command below, or run:

   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-panel.ps1
   ```

   `start-panel.ps1` will not stop a server or tunnel that is already running.

The kiosk does **not** reach the PC on port 8443 directly. On this PC **Avast** is the active firewall and ignores a Windows Firewall allow rule, so inbound TCP 8443 is blocked. The working path is an SSH reverse tunnel, bound to IPv4 loopback (not `localhost`, which can resolve to IPv6 on Windows while the server listens on IPv4):

```
ssh -N -o ServerAliveInterval=30 -R 8443:127.0.0.1:8443 root@10.42.1.234
```

Leave that window open. The root password on the dev image is empty; type `yes` if SSH asks to trust the host. The kiosk should then load `http://localhost:8443/`. That `localhost` URL is also a secure context, which matters for the microphone.

If the screen is stuck after the tunnel is up:

```
ssh root@10.42.1.234 "systemctl restart chromium-kiosk"
```

Preset buttons 1–4 are weather, a news brief, repeat the last answer, and stop/mute. The knob and back-button codes are still a best guess until you confirm them on `http://localhost:8443/keytest.html` (open that URL on the Car Thing) and copy the values into `static/input.js`.

## Flash a kiosk image onto the Car Thing

The images used on 3 December 2026 were built from [yocto-superbird](https://github.com/JoeyEamigh/yocto-superbird) **0.2.6** (commit `6c72b0afe0c461f5e14b6256d949737f32d74055`) plus a local Wi-Fi layer. Zips and SHA-256 hashes are documented in `image/FLASH-README.txt`. The zips are kept next to that file on the PC and are gitignored.

Use the **dev** image, and select the zip itself (do not unzip it in Terbium):

`image/superbird-kiosk-dev-image-superbird-flashthing.zip`

Dev includes SSH (empty root password), which you need for the kiosk-env override and the reverse tunnel. Prod is smaller and is not what we flashed.

### 1. Back up the stock firmware first

Do this before you flash anything. Community tools such as [bishopdynamics/superbird-tool](https://github.com/bishopdynamics/superbird-tool) (`--dump_device`) can dump partitions. Keep the dump somewhere safe.

### 2. USB driver (this unblocked flashing tonight)

Put the Car Thing into Amlogic mask-rom USB mode (`1b8e:c003`): **hold buttons 1 and 4 while plugging it into the PC over USB**.

The usual Terbium driver install is, in PowerShell: `irm https://driver.terbium.app/get | iex`. If Terbium then fails with **error -3, access denied**, install the **WinUSB** driver with [Zadig](https://zadig.akeo.ie/) for **both** device names you will see:

- **GX-CHIP** (mask-rom / flash mode)
- **Superbird** (fastboot stage)

Leave the Car Thing plugged in until Terbium says it is done. If the tool loses the device at the mode switch, Windows may still have it as Superbird (`18D1:FADA`). Click Connect again and pick Superbird. It is safe to retry; holding 1 and 4 on a replug always brings the chip back.

### 3. OneDrive and the file picker

If Terbium's local-archive picker looks empty at `Documents\grok-desk-panel\image`, you are probably in the OneDrive Documents folder, or Terbium opened a **folder** picker, which hides files. Point it at the zip, or copy the zip to a short path such as `C:\carthing\`. If the only button is "Restore Local Folder", extract the zip first and pick that folder.

### 4. After a successful flash

The ThingLabs boot screen is expected. The kiosk will not show Little Electro until the PC server and the SSH tunnel are running, and the kiosk URL override is in place (next section).

## Point the kiosk at this server

The image used here was baked with `CHROMIUM_KIOSK_URL = "http://eric-pc.local:8443/"`. That hostname did not resolve over USB. The working override, in `/opt/superbird-kiosk/kiosk-env`, is:

```
KIOSK_URL=http://localhost:8443/
KIOSK_EXTRA="--enable-features=AcceleratedVideoDecoder,allow_user_media_access --use-fake-ui-for-media-stream"
```

`KIOSK_EXTRA` **must be quoted**. The launcher sources this file as a shell script; if the second flag is left unquoted, the shell tries to run `--use-fake-ui-for-media-stream` as a command and `chromium-kiosk` crash-loops with exit 127.

From Eric-PC:

```
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\carthing-kiosk-env.ps1
```

Or copy `scripts/carthing-kiosk-env.sh` to the device and run it as root. The flags turn on getUserMedia in cast_shell (`allow_user_media_access`) and auto-grant the permission prompt. The hardware mics are present (`arecord -l` shows Superbird card 0, capture on `hw:0,0` and `hw:0,1`, 4-channel S32 little-endian). Tap-to-talk should be tried on the device after this override is applied.

Do not add `--use-fake-device-for-media-stream`; that would replace the real microphones. Leave `--disable-audio-output` on the baked command line — it is required to keep cast_shell from crashing, and it does not block capture.

## Rebuild the image later

There are no public prebuilt kiosk downloads from yocto-superbird itself. To rebuild, follow the current [yocto-superbird](https://github.com/JoeyEamigh/yocto-superbird) README and the kiosk example at `examples/meta-superbird-kiosk-example/README.md`.

Do **not** fork `yocto-superbird`. Pull it in as a [kas](https://kas.readthedocs.io/) dependency of your own repo, then copy and rename `examples/meta-superbird-kiosk-example/` into that repo.

On Windows, plan to do the build inside **WSL2** with Docker. You will need Docker or Podman, [kas](https://kas.readthedocs.io/), [just](https://github.com/casey/just), and [flashthing-cli](https://crates.io/crates/flashthing-cli).

The start URL is the distro knob `CHROMIUM_KIOSK_URL` in the example's `conf/distro/superbird-kiosk.conf`. You can leave a baked URL in the image and retarget later with `/opt/superbird-kiosk/kiosk-env` as above (no rebuild required). Prefer a `localhost` URL plus the reverse tunnel, or a reachable address on the USB network.

Build:

```
just build example-kiosk
```

Flashable zips land under `build/tmp/deploy/images/superbird/`, including:

- `superbird-kiosk-dev-image-superbird-flashthing.zip` (SSH, use this for bring-up)
- `superbird-kiosk-prod-image-superbird-flashthing.zip`

The first build is slow. Subsequent builds reuse sstate and ccache.

The Car Thing has **no built-in Wi-Fi**. The USB port boots as a gadget (power plus the USB network). The images documented in `image/FLASH-README.txt` also ship some USB Wi-Fi modules; switching the OTG port to host mode with `superbird-usb-role` drops the gadget network unless you confirm or persist the role. Test that on the dev image first, with another way back in (UART, or SSH before you flip).

## Microphone and clock fixes (3 December 2026)

**"No microphone available" on tap.** The Car Thing's only capture device is `hw:0,0` / `hw:0,1`, which accepts **4-channel S32_LE** and rejects the 2-channel S16 stream Chromium asks ALSA `default` for (journal: `PcmHwParams: Invalid argument`). Chromium then reports no usable input and `panel.js` shows the message. The rootfs is read-only, but the kiosk runs as root with `HOME=/var/lib/chromium-kiosk`, so the fix is an ALSA user config there:

```
scp scripts/car-thing.asoundrc root@10.42.1.234:/var/lib/chromium-kiosk/.asoundrc
ssh root@10.42.1.234 "systemctl restart chromium-kiosk"
```

It wraps the hardware in `dsnoop` (so Chromium can probe and record at once) and `plug` (channel and format conversion). It lives on `/var`, so it survives reboots. This is in addition to the quoted `KIOSK_EXTRA` flags above.

**Wrong time on the panel.** The Car Thing has no RTC and no NTP over USB, so its clock was about 2 h 40 min behind and `panel.js` formatted that. The panel now reads the PC's time from the `Date` header of `/status` (re-synced every minute) and formats it as `America/Los_Angeles`, so it stays right after any reboot. `scripts/start-panel.ps1` also sets the device clock and timezone from the PC.
## Security

- `XAI_API_KEY` lives only in `.env` on the PC. `.env` is gitignored. Never put the key in `CHROMIUM_KIOSK_URL`, `kiosk-env`, the page, or a git commit.
- If a key was pasted in chat or otherwise leaked, rotate it in the [xAI console](https://console.x.ai), put only the new value in `.env`, and restart the server.
- Prefer setting `PANEL_TOKEN` and putting only that token in the kiosk URL.
- Do not forward port 8443 on your router. On this PC, do not rely on a Windows Firewall rule; Avast is the firewall that actually matters.
- Set a spending limit in the xAI console. The server also rate-limits `/ask` and `/voice` to 30 requests per minute per IP.

## Publish this repo later

This folder is a local git repo. After you create an empty GitHub repository named `grok-desk-panel` under `Ericlewis-code`, and if `origin` is already set:

```
git branch -M main
git push -u origin main
```

If `origin` is not set yet:

```
git remote add origin https://github.com/Ericlewis-code/grok-desk-panel.git
git branch -M main
git push -u origin main
```

## What was verified on 3 December 2026

- Flashing the dev kiosk image with Terbium after the Zadig WinUSB fix, and a ThingLabs first-boot screen.
- USB network, SSH to `root@10.42.1.234`, and the reverse tunnel to `127.0.0.1:8443`.
- `/status` with `demo` false (once `XAI_API_KEY` is set) and `speech_to_text` true (once faster-whisper is installed).
- A live `/ask` answer, and `/voice` transcription of a test WAV to "What is the weather today?".
- The kiosk loading `http://localhost:8443/` (about 393 ms after a kiosk restart).
- ALSA capture on the device. Tap-to-talk through Chromium still needs a spoken try after the media-access flags are applied.

## Weather, screen description, voice, and the Electro link

The Car Thing has **no internet**: its only route is the USB-NCM link to the PC (`10.42.1.232/29`, no gateway). Everything online goes through the PC server.

- **Weather.** `GET /weather` fetches Open-Meteo (no key) for Los Angeles in Fahrenheit and mph, cached 10 minutes. The panel's weather tile shows it, and any question that mentions weather gets the live numbers injected into Little Electro's prompt.
- **What's on screen.** The **Screen** button, key `5`, or saying "what's on screen", "describe the screen" or "what am I looking at" sends a compact DOM snapshot (not a screenshot) to `POST /describe`, which asks Grok for one or two sentences.
- **Voice (Leo at 1.25x).** `POST /tts` calls xAI `/v1/tts` (`voice_id` leo, `speed` 1.25, MP3) using the key in `.env`. The panel plays answers, weather, and descriptions through it and falls back to browser speech if it fails. Override with `TTS_VOICE` and `TTS_SPEED`. **The Car Thing has no speaker or playback device** (`aplay -l` is empty and Chromium runs with `--disable-audio-output`), so audio plays and completes but is not audible there.
- **Two-way link to Electro.** Say "ask Electro ..." or "tell Electro ...", or press **Ask Electro** (with typed text, or tap it, speak, and tap again to send). `POST /electro/send` forwards `{id, kind, text, ts, from}` to the webhook in `LITTLE_ELECTRO_WEBHOOK_URL` with `Authorization: Bearer <LITTLE_ELECTRO_WEBHOOK_SECRET>`. Put the secret in `.env` yourself; it is never committed. Replies are POSTed to `/electro/reply` (this PC only) and stored in memory plus `electro-replies.jsonl`; the panel polls `GET /electro/inbox?since=<n>` every 5 seconds and reads replies aloud. Replies take about a minute.
