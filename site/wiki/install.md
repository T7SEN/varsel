---
about: Get the app for your PC.
related: pair updates remove
---

# Install Varsel

Only your PC needs an install. Your phone uses its browser.

## What you need

| | |
| --- | --- |
| PC | Windows 10 or 11, and League of Legends. Varsel doesn't run on a Mac |
| Phone | An Android phone, or an iPhone. Alerts on an iPhone need iOS 16.4 or later |
| Internet | On both. They don't have to be on the same Wi-Fi |

## Install it on your PC

1. Download `Varsel_<version>_x64-setup.exe` from the [latest release](https://github.com/T7SEN/varsel/releases/latest).
2. Run it. You don't need administrator rights, because it only installs for your Windows account.
3. Open Varsel. The first time, you see a code for your phone.

> [warn] Windows may stop you
> Varsel isn't signed with a paid certificate, so Windows can say "Windows protected your PC". Choose **More info**, then **Run anyway**. The [guide with pictures](/help/windows) also covers browsers that don't keep the file.

## After the first start

From now on, Varsel starts with Windows and waits in the tray next to the clock, without opening a window. If you don't like that, change it [in the settings](pc-settings).

You can open League before or after Varsel.

+++ Check that it's the real file
Every release has a file called `SHA256SUMS` with a long number in it. Open PowerShell in your Downloads folder and run this:

```
Get-FileHash .\Varsel_*_x64-setup.exe -Algorithm SHA256
```

The same number means it's the real installer (ignore capital letters). If it's different, delete the file and download it again.
+++
