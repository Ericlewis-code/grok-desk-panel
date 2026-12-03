Grok Desk Panel — Car Thing flash images
========================================

Built on 2026-12-03 (America/Los_Angeles) from yocto-superbird 0.2.6
(commit 6c72b0afe0c461f5e14b6256d949737f32d74055) plus a local Wi-Fi
layer. Do not flash until you have a stock-firmware backup.

Images (reassemble the .part files first if you still have splits)
------------------------------------------------------------------
  superbird-kiosk-dev-image-superbird-flashthing.zip
    441,676,352 bytes (422 MiB)
    SHA256: 8723f895b9c150b5d16403ab0287bcba20325304c17cd903051a8a992deafa2c
    Use this first. Adds SSH with an empty root password and VNC.

  superbird-kiosk-prod-image-superbird-flashthing.zip
    386,004,348 bytes (369 MiB)
    SHA256: 3dbe8b769fa7a16dd0ed08552d2d17fa1c394a2c3a68bcc4fc98dbae97c556bd

If you only have the .part files, from this folder in PowerShell:

  cmd /c "copy /b superbird-kiosk-dev-image-superbird-flashthing.zip.00.part+superbird-kiosk-dev-image-superbird-flashthing.zip.01.part+superbird-kiosk-dev-image-superbird-flashthing.zip.02.part+superbird-kiosk-dev-image-superbird-flashthing.zip.03.part+superbird-kiosk-dev-image-superbird-flashthing.zip.04.part+superbird-kiosk-dev-image-superbird-flashthing.zip.05.part+superbird-kiosk-dev-image-superbird-flashthing.zip.06.part+superbird-kiosk-dev-image-superbird-flashthing.zip.07.part+superbird-kiosk-dev-image-superbird-flashthing.zip.08.part+superbird-kiosk-dev-image-superbird-flashthing.zip.09.part+superbird-kiosk-dev-image-superbird-flashthing.zip.10.part+superbird-kiosk-dev-image-superbird-flashthing.zip.11.part+superbird-kiosk-dev-image-superbird-flashthing.zip.12.part+superbird-kiosk-dev-image-superbird-flashthing.zip.13.part superbird-kiosk-dev-image-superbird-flashthing.zip"

  cmd /c "copy /b superbird-kiosk-prod-image-superbird-flashthing.zip.00.part+superbird-kiosk-prod-image-superbird-flashthing.zip.01.part+superbird-kiosk-prod-image-superbird-flashthing.zip.02.part+superbird-kiosk-prod-image-superbird-flashthing.zip.03.part+superbird-kiosk-prod-image-superbird-flashthing.zip.04.part+superbird-kiosk-prod-image-superbird-flashthing.zip.05.part+superbird-kiosk-prod-image-superbird-flashthing.zip.06.part+superbird-kiosk-prod-image-superbird-flashthing.zip.07.part+superbird-kiosk-prod-image-superbird-flashthing.zip.08.part+superbird-kiosk-prod-image-superbird-flashthing.zip.09.part+superbird-kiosk-prod-image-superbird-flashthing.zip.10.part+superbird-kiosk-prod-image-superbird-flashthing.zip.11.part superbird-kiosk-prod-image-superbird-flashthing.zip"

Then verify:

  Get-FileHash -Algorithm SHA256 superbird-kiosk-dev-image-superbird-flashthing.zip
  Get-FileHash -Algorithm SHA256 superbird-kiosk-prod-image-superbird-flashthing.zip

1. Back up stock firmware first
   Use Nocturne/Terbium or flashthing to save the original Spotify image
   before writing anything. Keep that backup somewhere safe.

2. Windows USB driver (Amlogic mask-rom, USB ID 1b8e:c003)
   In PowerShell (Admin is usually required):

     irm https://driver.terbium.app/get | iex

3. Enter flashing mode
   Unplug the Car Thing. Hold buttons 1 and 4 (first and last of the
   top row) and plug its USB-C into the PC. Keep holding a few seconds
   until Windows enumerates a new USB device, vendor/product 1b8e:c003.

4. Flash
   flashthing-cli on Windows is unverified in this project; if the
   Windows build is missing or fails, install it from
   https://crates.io/crates/flashthing-cli (needs Rust: cargo install
   flashthing-cli) or flash from WSL/Linux once WSL can see the USB
   device.

     flashthing-cli superbird-kiosk-dev-image-superbird-flashthing.zip

   After a successful flash the device should boot the kiosk and, over
   the USB cable, answer as superbird-kiosk.local.

Kiosk URL
---------
Chromium is baked to open:

  http://eric-pc.local:8443/

That is the USB-wired path to the desk-panel server on Eric-PC
port 8443. The device runs a USB-CDC-NCM gadget and DHCP server on a
per-serial 10.42.1.x/29, so the PC's numeric IP is not fixed. The
device itself is <hostname>.local (superbird-kiosk.local). The PC
should appear as eric-pc.local if mDNS/Bonjour is working on Windows.

If the page does not load, retarget without rebuilding: on the device
(SSH on the dev image) create /opt/superbird-kiosk/kiosk-env with:

  KIOSK_URL=http://10.42.1.N:8443/

where 10.42.1.N is the address the PC got on the USB NCM adapter
(or use the fallback subnet 10.42.1.1 if the serial-derived range
happens to be the default). Leave the Car Thing plugged into the PC
for the first bring-up. That gives it power and the gadget network.

Wi-Fi (optional, later)
-----------------------
These images include mt7601u and rtl8xxxu kernel modules, firmware
(linux-firmware-mt7601u, rtl8192cu, rtl8188, rtl8723), wpa-supplicant,
iw, and wireless-regdb-static. Built-in Wi-Fi stays disabled.

A USB Wi-Fi adapter needs USB host mode, which drops the gadget
network and adb:

  superbird-usb-role to-host          # reverts in 300s unless confirmed
  superbird-usb-role confirm
  superbird-usb-role persist host     # host role on every boot
  superbird-usb-role to-device
  superbird-usb-role status

Confirm over another link (UART, or SSH before you flip) or you will
lose the USB network. Test this on the dev image first.
