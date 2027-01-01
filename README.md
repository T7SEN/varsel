<a href="https://varsel.t7sen.com"><img src=".github/readme/cover.webp" width="100%" alt="Varsel: accept your League match from your phone. Three phones show the queue, a found match with a big Accept button, and champion select."></a>

<p align="center">
  <b>Run your League of Legends lobby, queue and champion select from your phone.</b><br>
  A small tray app for Windows and a web app for your phone. Free, with no account and no ads.
</p>

<p align="center">
  <img alt="For Windows 10 and 11" src="https://img.shields.io/badge/PC-Windows_10_and_11-1f8791?labelColor=0a2a40">
  <img alt="For Android and iPhone" src="https://img.shields.io/badge/phone-Android_and_iPhone-1f8791?labelColor=0a2a40">
  <a href="LICENSE"><img alt="PolyForm Strict license" src="https://img.shields.io/badge/license-PolyForm_Strict-1f8791?labelColor=0a2a40"></a>
</p>

<p align="center">
  <a href="https://github.com/T7SEN/varsel/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/badge/Download_for_Windows-1f8791?style=for-the-badge"></a>
  <a href="https://varsel.t7sen.com"><img alt="Website" src="https://img.shields.io/badge/Website-0a2a40?style=for-the-badge"></a>
  <a href="https://varsel.t7sen.com/wiki"><img alt="Wiki" src="https://img.shields.io/badge/Wiki-0a2a40?style=for-the-badge"></a>
</p>

<p align="center">
  <a href="#what-it-does">What it does</a> ·
  <a href="#set-it-up">Set it up</a> ·
  <a href="#good-to-know">Good to know</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#build-it-yourself">Build it yourself</a> ·
  <a href="#license">License</a>
</p>

<br>

<table>
  <tr>
    <td width="25%" align="center" valign="top"><img src=".github/readme/lobby.webp" alt="The lobby on a phone, with the group, the lanes and the Find match button"><br><b>Start the queue</b><br><sub>Mode, lanes and invites too</sub></td>
    <td width="25%" align="center" valign="top"><img src=".github/readme/found.webp" alt="A found match on a phone, with eight seconds left and the Accept button"><br><b>Accept the match</b><br><sub>Your phone alerts you</sub></td>
    <td width="25%" align="center" valign="top"><img src=".github/readme/pick.webp" alt="Champion select on a phone, with favorites, all champions and the Lock in button"><br><b>Ban and pick</b><br><sub>Runes, spells and skin included</sub></td>
    <td width="25%" align="center" valign="top"><img src=".github/readme/aram.webp" alt="ARAM on a phone, with the available champions and the team to trade with"><br><b>Play ARAM</b><br><sub>Take a champion or trade</sub></td>
  </tr>
</table>

Varsel only does what you tap. It never accepts, declines or picks anything by itself.

> [!NOTE]
> This is the first version. It has been used in real games with an Android phone. Nobody has tried it on an iPhone yet.

## What it does

<table>
  <tr>
    <td width="50%" valign="top"><b>Queue</b><br>Start and cancel it, and pick the game mode and your lanes. In Swiftplay, choose your two picks with their lanes, runes, spells and skins.</td>
    <td width="50%" valign="top"><b>Alerts</b><br>Your phone tells you when a match is found, when someone invites you, and when it's your turn to ban or pick. Each kind has its own switch.</td>
  </tr>
  <tr>
    <td valign="top"><b>Champion select</b><br>Ban, pick and lock in, choose your runes, spells and skin, and swap with your team.</td>
    <td valign="top"><b>ARAM and ARAM: Mayhem</b><br>Choose your card, take a champion that nobody uses, and trade with your team.</td>
  </tr>
  <tr>
    <td valign="top"><b>Your group</b><br>Invite friends or anyone whose Riot ID you know, answer invites, kick, change the leader and leave the lobby.</td>
    <td valign="top"><b>After the game</b><br>Go straight back to the lobby, and start the next queue from wherever you are.</td>
  </tr>
</table>

### On your PC

Varsel sits in the tray, next to the clock. Its window shows what's going on in League and what came from your phone.

<img src=".github/readme/pc.webp" width="100%" alt="Varsel's window on a PC during champion select: the team's champions, the time left, and a list of what happened, with a match that was accepted from the phone">

## Set it up

You need Windows 10 or 11, and an Android phone or an iPhone. Alerts on an iPhone need iOS 16.4 or later, and keeping its screen on needs 18.4.

1. **Install it.** Download `Varsel_<version>_x64-setup.exe` from the [latest release](https://github.com/T7SEN/varsel/releases/latest) and run it. It installs for your Windows user only and doesn't need administrator rights.
2. **Open Varsel.** The first time, its window opens with the code for your phone.
3. **Scan the QR code** with your phone and follow the steps there. On an iPhone, you add Varsel to the Home Screen first.

> [!IMPORTANT]
> Windows may say "Windows protected your PC", because the app isn't signed with a paid certificate. If you downloaded it from the page above, choose **More info**, then **Run anyway**.

<details>
<summary><b>Check that the file is the real one</b></summary>
<br>

Compare its checksum with `SHA256SUMS` from the same release:

```powershell
Get-FileHash .\Varsel_*_x64-setup.exe -Algorithm SHA256
```

</details>

<details>
<summary><b>How updates work</b></summary>
<br>

Varsel looks for updates by itself. It waits until no phone is connected, and never installs one between the start of a queue and the end of the game. It only takes files signed with Varsel's own key.

</details>

<details>
<summary><b>Remove it</b></summary>
<br>

Remove your phones in Varsel first, under **Phones**, so the server forgets them too. Then uninstall Varsel in Windows' settings, under **Apps**. Tick **Delete the application data** to delete your saved phones and settings too. On your phone, delete Varsel from the Home Screen.

</details>

## Good to know

- **Champion select on the phone is for normal Summoner's Rift games, ARAM and ARAM: Mayhem.** In Arena and other special modes, you pick on your PC.
- **After a League patch, champion select on the phone stays off** until it has been checked, unless you turn it on yourself. Riot doesn't support other apps using the League client and can change it in any patch. If a patch breaks a button, Varsel turns that button off until it's fixed.
- **If your phone loses its connection, someone has to be at the PC.** Varsel shows that it's lost, and it doesn't say "Accepted" until League does.
- **Your PC has to be on.** Varsel keeps it awake in queue, but it can't wake it up. Plug a laptop in, because Windows can put it to sleep on battery anyway.
- **A very warm Android phone can hold alerts back** until you unlock it. Keep Varsel open until it cools down.

Something doesn't work? Open Varsel's settings, choose **Report a problem**, and it makes the report for you. [Help](https://varsel.t7sen.com/help) has quick fixes, and the [wiki](https://varsel.t7sen.com/wiki) explains every part.

## Privacy

There are no accounts, ads or tracking. What your PC and your phone say to each other is encrypted, and the server in between passes it on without being able to read it.

<details>
<summary><b>What the server and other services can see</b></summary>
<br>

- The phone app itself comes from Varsel's website, as with every web app.
- Alerts go through the alert service of your phone's browser, such as Google's or Apple's. They are encrypted too.
- Pictures from the game load from Riot's own servers, so Riot can see the IP address of your phone and your PC, and which pictures they ask for.
- The server remembers the public keys of your PC and your phones, and which of them belong together. It sees the address your browser gave your phone for alerts while it sends one, and doesn't keep it.
- While your PC or phone is connected, the server knows its IP address, to stop one network from using up everything. It doesn't save the address, only daily counts.
- Cloudflare hosts the website and the server. It keeps a sample of visits, with their IP addresses, for up to 31 days.
- The PC app asks GitHub for new versions, and Varsel's own server which buttons to turn off for a League patch.

</details>

[The privacy page](https://varsel.t7sen.com/privacy) has all of it, and how to delete everything. Found a security hole? [Report it privately](SECURITY.md).

## Build it yourself

<details>
<summary><b>What you need and how to build it</b></summary>
<br>

The PC app is written in Rust with Tauri, the phone app and the website in TypeScript, and the server runs on Cloudflare Workers.

You need Windows 10 or 11 (x64), Rust 1.100.1 with the MSVC build tools, Node 26.15.0, pnpm 12.29.0 and wasm-pack 0.15.2.

```powershell
pnpm install --frozen-lockfile
pnpm --filter varsel-ui build
cargo test --workspace --all-features
pnpm --filter varsel-phone test
pnpm --filter varsel-ui test
pnpm --filter varsel-relay test
pnpm --filter varsel-site test
```

The end-to-end tests start the relay, the PC app and a stand-in for the League client, then break the connection between them on purpose. They run in Chromium and WebKit, which Playwright downloads once:

```powershell
pnpm --filter varsel-e2e exec playwright install chromium webkit
pnpm --filter varsel-e2e test
```

</details>

## License

Copyright (C) 2026 [T7SEN](https://github.com/T7SEN)

You can read Varsel's source code, build it, and use it for free for anything noncommercial. You can also use it while you stream or make videos, even if you earn money from them. You can't change it, share copies of it or make money from it in other ways. The full terms are in [LICENSE](LICENSE): the PolyForm Strict License 1.0.0, with an extra permission for streams and videos.

The packages inside Varsel have their own licenses. The PC app shows them under Settings, and the phone app under About. After a package changes, `cargo xtask licenses` collects them again.

<br>

<sub>Varsel isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.</sub>
