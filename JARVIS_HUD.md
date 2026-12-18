# JARVIS HUD

A voice-first, always-listening desktop assistant with a full-screen holographic
dashboard, built on top of [OpenJarvis](https://github.com/open-jarvis/OpenJarvis).

Say **"Hey Jarvis"** or **clap twice**, and talk. It answers out loud, controls
your music, volume and brightness, reads the news and weather for where you
are, briefs you on your unread email in the morning, looks at your screen when
you ask, and remembers what you tell it.

> Windows 10/11 only for now. The dashboard runs anywhere, but music, volume,
> brightness, screen capture and the launcher scripts use Windows features.

## Quick start

1. Download the project (**Code → Download ZIP** and unzip it, or `git clone`).
2. Open the folder, right-click **`scripts\setup-jarvis.ps1`** → **Run with
   PowerShell**. Or from a terminal in the project folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\setup-jarvis.ps1
   ```

3. When Notepad opens your keys file, paste one free key (see below), save and
   close it.
4. JARVIS opens. **Allow the microphone** when the window asks, then say
   "Hey Jarvis".

The setup installs what is missing (uv for Python, and Node.js through winget
if you agree), builds the dashboard and creates **JARVIS** shortcuts on your
Desktop and in the Start Menu. It asks whether JARVIS should start when you
sign in. Run it again any time, for example after updating the project.

### Requirements

- Windows 10 or 11, a microphone and speakers
- Node.js 22 or newer and [uv](https://docs.astral.sh/uv/) (the setup can
  install both)
- Microsoft Edge or Google Chrome (the dashboard opens in its own app window)
- About 3 GB of free disk space. 8 GB of RAM is enough when you use a cloud
  brain.

## Brains (the language model)

JARVIS needs **one** of these. The first three are free and need no credit card.

| Provider | Get a key | Notes |
|---|---|---|
| Groq | https://console.groq.com/keys | Fastest. Also reads screenshots. Recommended. |
| OpenRouter | https://openrouter.ai/keys | Many free models, a daily free quota, and the Fish Audio voice. |
| Google Gemini | https://aistudio.google.com/apikey | Free tier; often busy. |
| Ollama | https://ollama.com | Runs on your own PC, no key, no internet. Needs a strong PC. |

Keys go in **`%USERPROFILE%\.openjarvis\cloud-keys.env`**, never in the project
folder. From the dashboard: **gear icon → Brain → Open my brain keys file**,
paste the key, save, then **Reload brains**. The template with every option is
[`configs/cloud-keys.env.example`](configs/cloud-keys.env.example).

With **Auto** selected (the default), JARVIS tries the fastest available brain
first and falls back to the next one if a free model is busy or out of quota.

## Things to say

| You say | JARVIS does |
|---|---|
| "Hey Jarvis" / two claps | Wakes up and listens |
| "Good morning, Jarvis" | Wake-up song, then date, weather, headlines and today's unread email |
| "What's the news?" / "How's the weather?" | Live headlines and weather for where you are |
| "Play Blinding Lights by The Weeknd" | Starts it in the Spotify app |
| "Pause" / "Next song" / "Volume to 40" / "Mute" | Controls playback and system volume |
| "Brightness down" / "Brightness to 70" | Changes the laptop screen brightness |
| "Can you see my screen? Summarise this" | Looks at the screen you are working on; can summarise, translate or explain it |
| "Any unread emails today?" | Lists today's unread mail (needs Gmail connected) |
| "Remember that I prefer metric units" / "Forget that" | Saves to, or removes from, its memory |
| "Open YouTube" / "Search for…" / "Open Notepad" | Opens sites, searches, launches common apps |
| "Go to sleep" | Stops listening until the next wake word |

While music is playing, JARVIS turns other apps down whenever it listens or
talks. After the first command, start follow-ups with its name ("Jarvis, …")
so song lyrics are never mistaken for you.

## Make it yours

Everything is under the **gear icon**:

- **Names**: what the assistant is called (also its wake word), your name, how
  it addresses you ("sir", or nothing), and your city (empty = detected
  automatically).
- **Humour setting**: 0 to 100, from serious to deadpan robot.
- **Skin** and **Core**: several themes (Void, Night City, Synthwave, Matrix…)
  and animated cores (black hole, nebula, galaxy, globe).
- **Voice**: dozens of voices with pitch and speed sliders, and a saved
  "Jarvis voice".
- **Morning routine**: your wake-up song. For instant playback, drop an audio
  file named `wake-up.mp3` into the music folder (button in settings).
- **Modes** (bottom bar): Auto (wake word), Realtime (open mic), General
  (click to talk), Mute.

To read your email, connect Gmail once on the classic interface's
**Data Sources** page (message bubble icon, top right), using a Google
[app password](https://myaccount.google.com/apppasswords).

## Your data and privacy

Nothing personal is stored in the project folder. It all lives in
`%USERPROFILE%\.openjarvis`:

| Path | What |
|---|---|
| `cloud-keys.env` | Your API keys |
| `connectors\` | Connected accounts, such as Gmail |
| `memory\facts.md` | Things you asked JARVIS to remember (plain text, edit freely) |
| `memory\conversation.jsonl` | A log of every exchange |
| `music\` | Your own music files |

What leaves your PC:

- **Your voice** is turned into text on your own PC. Audio is never uploaded.
- **What you say** (as text) goes to the brain you chose, together with recent
  conversation and remembered facts. With Ollama it stays on your PC.
- **Replies** are spoken by Microsoft's free online voice service (or Fish
  Audio through OpenRouter, if you pick that voice).
- **Live information**: questions that need it are looked up on DuckDuckGo,
  Google News and wttr.in. Your approximate location comes from ip-api.com.
- **Email**: only the sender and subject of today's unread messages, and only
  when you ask or during the morning briefing. Never the message body. Mail is
  never marked as read.
- **Screenshots** are taken only when you ask JARVIS to look at your screen,
  and go to the brain answering that one question.

JARVIS cannot click or type inside other apps. That is deliberate: an
always-listening assistant that acts on a misheard word could send or delete
something.

## Troubleshooting

- **"Microphone blocked"**: click the lock icon in the JARVIS window's address
  bar and allow the microphone, then click the message in the Voice panel.
- **It answers "I couldn't reach any of my brains"**: no key is set, or every
  free model is busy. Add a Groq key, or try again in a minute.
- **It does not hear "Jarvis"**: raise **Voice sensitivity** in settings, or
  check that the right microphone is the Windows default.
- **A change does not show up after updating**: run `scripts\setup-jarvis.ps1`
  again; it rebuilds the dashboard and restarts the server.
- **Logs**: `%USERPROFILE%\.openjarvis\server.log` and
  `%LOCALAPPDATA%\JarvisHUD\launcher.log`.

To stop JARVIS starting at sign-in:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\jarvis-hud-autostart.ps1 -Remove
```

## Where the code is

| Part | Files |
|---|---|
| Dashboard | `frontend/src/pages/HudPage.tsx`, `frontend/src/hud/` |
| Voice loop, wake word, clap detection | `frontend/src/hud/useJarvis.ts`, `voiceEngine.ts` |
| Brains (Groq, Gemini, OpenRouter) | `src/openjarvis/server/hud_openrouter.py` |
| Live info and email | `src/openjarvis/server/hud_search.py` |
| Volume, brightness, ducking | `src/openjarvis/server/hud_audio.py` |
| Memory | `src/openjarvis/server/hud_memory.py` |
| PC actions, music, endpoints | `src/openjarvis/server/hud_routes.py` |
| Launcher and setup | `scripts/setup-jarvis.ps1`, `jarvis-hud.ps1`, `jarvis-hud-autostart.ps1` |

## Credits and licence

Built on [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) by the
OpenJarvis authors, licensed under the Apache License 2.0 (see
[`LICENSE`](LICENSE)). This fork keeps that licence. JARVIS is a fan project
and is not affiliated with Marvel or any film studio.
