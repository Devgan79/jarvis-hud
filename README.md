# JARVIS

Your own voice assistant for Windows. Say **"Hey Jarvis"** or **clap twice**, and talk.

It answers out loud, plays music on Spotify, changes your volume and screen brightness,
tells you the news and weather, reads your new emails in the morning, looks at your
screen when you ask, and remembers what you tell it.

![JARVIS answering a question](media/demo.gif)

<table>
  <tr>
    <td><img src="media/hud-nightcity.png" alt="Night City skin"></td>
    <td><img src="media/hud-galaxy-focus.png" alt="Galaxy core in focus mode"></td>
  </tr>
  <tr>
    <td><img src="media/hud-blackhole.png" alt="Black hole core"></td>
    <td><img src="media/hud-settings.png" alt="Settings"></td>
  </tr>
</table>

## Install

1. Download this project (**Code → Download ZIP**) and unzip it.
2. Right-click **`scripts\setup-jarvis.ps1`** and choose **Run with PowerShell**.
3. When Notepad opens, paste one free key, save, and close it.
   Get one here (free, no card): **https://console.groq.com/keys**

That's it. JARVIS opens. Allow the microphone and say "Hey Jarvis".

Next time, open it from the **JARVIS** icon on your Desktop or Start Menu.

## Try saying

- "Good morning, Jarvis"
- "What's the weather?" · "What's the news?"
- "Play Blinding Lights by The Weeknd" · "Next song" · "Volume to 40"
- "Brightness down"
- "Can you see my screen? Summarise this"
- "Remember that I like my coffee black"
- "Go to sleep"

Change the name, voice, look and more with the **gear icon**.

## Good to know

- Needs Windows 10 or 11, a microphone, and Microsoft Edge or Chrome.
- Your keys, memory and settings stay on your PC in `%USERPROFILE%\.openjarvis`.
  They are never part of this project.
- For email, connect Gmail once: chat icon (top right) → **Data Sources** → Gmail.
- Not working? Run `scripts\setup-jarvis.ps1` again.

## Credits

Built on [OpenJarvis](https://github.com/open-jarvis/OpenJarvis), Apache License 2.0
(see [LICENSE](LICENSE)). JARVIS is a fan project, not affiliated with Marvel.
