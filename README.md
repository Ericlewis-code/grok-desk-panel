# Grok Desk Panel

A starter backend and 800×480 panel page for running **Electro**, a Grok-powered desk companion, on a discontinued Spotify Car Thing. The Car Thing is only the screen, knob, buttons, and microphone. Your main PC holds the API key and does the work.

This repo is the PC side: a small FastAPI server and a kiosk page. The Car Thing, after you flash a Linux kiosk image, just opens that page full screen.

The assistant's name on the panel is **Electro**. There are no Grok or xAI logos in the UI.

Suggested GitHub home (not created for you): [github.com/Ericlewis-code/grok-desk-panel](https://github.com/Ericlewis-code/grok-desk-panel).

## What's in here

| Path | Role |
| --- | --- |
| `server.py` | FastAPI app: `GET /` serves the panel, `POST /ask` answers questions, `POST /voice` transcribes audio, `GET /keytest.html` is a key-code helper |
| `static/panel.html` | 800×480 desk panel (clock, tap-to-talk, answers, home) |
| `static/input.js` | Knob, preset, and back-button mapping (edit `KEYMAP` at the top after you test) |
| `static/keytest.html` | Shows raw key and wheel codes from the Car Thing |
| `.env.example` | `XAI_API_KEY`, `XAI_MODEL`, `PANEL_TOKEN` — copy to `.env` on the PC only |
| `run_server.bat` / `run_server.ps1` | Create a venv, install requirements, start the server on port 8443 |

If `XAI_API_KEY` is unset, `/ask` returns canned demo answers. If it is set, the server calls the xAI Chat Completions API at `https://api.x.ai/v1/chat/completions` (OpenAI-compatible; see [the current docs](https://docs.x.ai)). The key never goes in the page, the APK, or the Car Thing.

`POST /voice` uses **faster-whisper** when that package is installed in the venv. Otherwise it returns a clear `speech-to-text not set up yet` message. Install it later with `pip install faster-whisper` inside the venv.

## Run it on the PC

1. Copy `.env.example` to `.env`. Leave `XAI_API_KEY` blank for demo mode, or paste a key from the [xAI console](https://console.x.ai). Optionally set `PANEL_TOKEN` to a shared secret.
2. Double-click `run_server.bat`, or in PowerShell: `.\run_server.ps1`.
3. In a desktop browser, open [http://127.0.0.1:8443](http://127.0.0.1:8443) and size the window to **800×480**. Type a question, or use Enter as a stand-in for a knob press, the arrow keys or scroll wheel to move an answer, `1`–`4` for the presets (weather, news brief, repeat last, stop/mute), and Escape to go home.
4. From another machine on your LAN, use `http://<your-pc-ip>:8443`. If you set `PANEL_TOKEN`, add it to the URL: `http://<your-pc-ip>:8443/?token=...`.
5. When you are ready for live answers, put `XAI_API_KEY` in `.env` and restart the server. Check [docs.x.ai](https://docs.x.ai) if you need a current model id; `XAI_MODEL` defaults to `grok-4.7`.

The server binds to `0.0.0.0:8443` so the Car Thing can reach it. It also rejects clients that are not on a private LAN address, unless they present `PANEL_TOKEN`. HTTP is fine on a trusted home network. Browsers often refuse the microphone on plain HTTP except at `localhost`, so for voice from the Car Thing you will likely want HTTPS. [mkcert](https://github.com/FiloSottile/mkcert) can mint a local certificate; this starter does not configure TLS for you.

To confirm key codes on the device, open `http://<your-pc-ip>:8443/keytest.html`, press and turn the controls, then copy the printed `key` / `code` / `keyCode` values into the `KEYMAP` object at the top of `static/input.js`. The defaults are guesses used by other Car Thing desk-panel projects and have not been confirmed on your unit.

## Flash a kiosk image onto the Car Thing

These steps follow the current [yocto-superbird](https://github.com/JoeyEamigh/yocto-superbird) README and the kiosk example at `examples/meta-superbird-kiosk-example/README.md`. I have read those docs; I have not built the image or flashed a Car Thing myself.

There are **no prebuilt kiosk downloads**. You have to build the image.

Do **not** fork `yocto-superbird`. The project tells you to pull it in as a [kas](https://kas.readthedocs.io/) dependency of your own repo, then copy and rename `examples/meta-superbird-kiosk-example/` into that repo. The stand-up checklist is in that example README.

### 1. Back up the stock firmware first

Do this before you flash anything. The yocto-superbird README does **not** document a dump command, so I cannot give a verified official backup recipe from that repo. Community tools such as [bishopdynamics/superbird-tool](https://github.com/bishopdynamics/superbird-tool) (`--dump_device`) can dump partitions. I have not run that tool. Keep the dump somewhere safe.

### 2. Host prerequisites

On Windows, plan to do the build inside **WSL2** with Docker. The yocto-superbird README describes Linux and macOS hosts; I have not verified a Windows-native or WSL2 build.

You will need:

- Docker or Podman (the Justfile defaults to Docker; use `KAS_CONTAINER_ENGINE=podman` otherwise)
- [kas](https://kas.readthedocs.io/) (`pipx install kas` is one option)
- [just](https://github.com/casey/just)
- [flashthing-cli](https://crates.io/crates/flashthing-cli): `cargo install flashthing-cli`

On Windows, flashthing-cli may need the Terbium USB driver: in PowerShell, `irm https://driver.terbium.app/get | iex`. I have not run that installer.

### 3. Point the kiosk at this server

The start URL is the distro knob **`CHROMIUM_KIOSK_URL`** in:

`examples/meta-superbird-kiosk-example/conf/distro/superbird-kiosk.conf`

The default is `file:///usr/share/superbird-kiosk-default/index.html` (a placeholder page baked into the image). Change it to your PC before you build, for example:

```
CHROMIUM_KIOSK_URL = "http://192.168.1.20:8443/"
```

Use your real LAN IP, and append `?token=...` if you set `PANEL_TOKEN`. After you copy the example layer into your own repo, the same knob lives in that layer's distro conf (the example README walks through renaming it).

The kiosk image in yocto-superbird **0.2.6** ships **Chromium cast_shell 147**, not Chromium 69. This page does not depend on 69-era JavaScript limits. If your build is older or newer, check what actually launches; I have not booted an image to confirm the version on a device.

### 4. Build

From the yocto-superbird tree, or from your own kas wrapper repo once you have one:

```bash
just build example-kiosk
```

The flashable zip lands at:

`build/tmp/deploy/images/superbird/superbird-kiosk-prod-image-superbird-flashthing.zip`

The first build is slow. Subsequent builds reuse sstate and ccache. The official README also mentions a public sstate mirror.

### 5. Flash

Put the Car Thing into Amlogic mask-rom USB mode (`1b8e:c003`): **hold buttons 1 and 4 while plugging it into the PC over USB**. Then:

```bash
just flash superbird-kiosk-prod-image
```

That invokes `flashthing-cli` on the zip above. Over USB networking the kiosk image should appear as **`superbird-kiosk.local`**. You can SSH from the yocto-superbird tree with `just ssh` once it is up.

### 6. Wi-Fi

The Car Thing has **no built-in Wi-Fi** on this image stack. The USB port boots as a gadget (that's how `superbird-kiosk.local` works while it is plugged into the PC). To use a USB Wi-Fi adapter you have to:

1. Flip the OTG port to host mode with `superbird-usb-role` (see the yocto-superbird README; flipping to host drops the gadget network unless you confirm or persist the role).
2. Add the host-side USB Wi-Fi kernel modules you need. The BSP README says default images do not ship those class drivers, and that a downstream image should add them with a kernel config fragment through a **`linux-superbird` bbappend**, plus `IMAGE_INSTALL:append` for the modules. I have not written or tested that bbappend.

[treedon/car-thing-desk-panel](https://github.com/treedon/car-thing-desk-panel) is a working reference for a yocto-superbird kiosk that adds Wi-Fi for a USB adapter (including `usb_modeswitch` to wake some adapters, and a provision script). Look in that project's `device/` layer rather than copying guessed file names from here. Without Wi-Fi, the panel works while the Car Thing stays plugged into the PC, which supplies both power and the USB network.

## Security

- `XAI_API_KEY` lives only in `.env` on the PC. `.env` is gitignored. Never put the key in `CHROMIUM_KIOSK_URL`, the page, or a git commit.
- Prefer setting `PANEL_TOKEN` and putting only that token in the kiosk URL.
- Do not forward port 8443 on your router.
- Set a spending limit in the xAI console. The server also rate-limits `/ask` and `/voice` to 30 requests per minute per IP.
- If a key leaks, revoke it and make a new one.

## Publish this repo later

This folder is a local git repo only. Nothing has been pushed. After you create an empty GitHub repository named `grok-desk-panel` under `Ericlewis-code`:

```bash
git remote add origin https://github.com/Ericlewis-code/grok-desk-panel.git
git branch -M main
git push -u origin main
```

## What I could not verify

- Building yocto-superbird, including on WSL2.
- Flashing or unbricking a Car Thing.
- An official stock-firmware dump command in yocto-superbird.
- The exact key and wheel codes on your unit.
- A specific USB Wi-Fi adapter, the `linux-superbird` bbappend contents, or `superbird-usb-role` on hardware.
- Microphone capture inside the kiosk browser over HTTP vs HTTPS.
- faster-whisper on this starter (it is optional and was not installed for the demo-mode tests).
- A live xAI API call from this server (demo mode was tested with no key).
