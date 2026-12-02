# Meet Archive Studio

A static website for recording a browser tab or Google Meet to your device, playing saved recordings, and transcribing audio in your browser. The optional Google connection can show Calendar meetings and Meet artifacts when your account is eligible.

The source is plain HTML, CSS, and JavaScript. There is no build step, server database, or `.env` file. `index.html` is the entry point, so this folder can be uploaded to a Git repository or published with GitHub Pages.

## Run locally

In VS Code, open this folder and click **Run Python File** on `run_local.py`. The script starts the site and opens it in your browser at <http://localhost:8000>. Leave the VS Code terminal open while using the tool; press **Ctrl+C** there to stop it.

You can also run it from the VS Code terminal:

```powershell
py run_local.py
```

Python 3 is required. If `py` is unavailable, use `python run_local.py`. You can choose another port with `py run_local.py --port 8001`.

Open the local site in Chrome or Edge. Screen capture and microphone access require a secure browser context; `localhost` and HTTPS are supported. Keep the site tab open until the recording is saved.

## Put it on GitHub

This folder is already a local Git repository on the `main` branch. Create an empty **public** repository on GitHub without adding a README, `.gitignore`, or license. Then run these commands in this folder, replacing the example URL with your repository URL:

```powershell
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git push -u origin main
```

To host it on GitHub Pages, open the repository's **Settings → Pages**, choose **Deploy from a branch**, and select **main** and **/(root)**. GitHub Pages will serve this `index.html` over HTTPS. The website has no site password: anyone with its public URL can open and use the local recorder. Connecting a Google account is optional and only needed for Calendar and Meet API features.

## Google connection

The recorder and local library work without connecting Google. For Calendar and Meet API features:

1. Create a Google Cloud project and enable the Google Calendar API and Google Meet REST API.
2. Configure the OAuth consent screen. Add your Gmail address as a test user while the app is in testing.
3. Create an OAuth 2.0 **Web application** client ID. Add the exact origin shown on the site's **Google setup** page to **Authorized JavaScript origins**. For local testing, this is `http://localhost:8000`; for GitHub Pages, it is usually `https://YOUR-USERNAME.github.io`.
4. Paste the client ID into the site's **Google setup** page and connect. The app requests `calendar.events.readonly`, `meetings.space.settings`, and `meetings.space.readonly` scopes.

Do not commit a Google client secret or an OAuth access token. This website uses a public OAuth client ID entered in the browser; access tokens are held in memory. Google's native Meet recording and transcription require an eligible account and organizer permissions.

## Files and privacy

- Recordings are saved as `.webm` files on your device. A file picker is used when supported; otherwise the browser downloads the video after recording.
- Each recording gets a local date and sequence, such as `meeting-2026-12-01-01.webm`, `meeting-2026-12-01-02.webm`, and so on. The name you enter is used as the prefix.
- The meeting library stores file references or imported copies and transcripts in this browser's IndexedDB. Clearing site data can remove its library index and transcripts. Separately saved device files remain on your device.
- Browser storage is tied to the website origin. A GitHub Pages copy will not automatically show recordings or transcripts from the original hosted site. Use **Add local file** to add saved videos there.
- Transcription runs locally with a multilingual Whisper Tiny model downloaded on first use. Long files can take time or exceed browser memory. Imported files need the **Transcribe** action; new recordings can transcribe after saving.
- The microphone starts muted and can be toggled during recording. Shared tab audio depends on the browser's sharing prompt. Tell participants when you record a meeting.

## Source files

| File | Purpose |
| --- | --- |
| `index.html` | Website layout and controls |
| `run_local.py` | Starts the local website from VS Code |
| `app.js` | Recording and optional Google connection |
| `local.js` | Device library, player, and transcription controls |
| `styles.css`, `local.css` | Website styling |
| `transcribe-worker.js` | In-browser speech model worker |
| `media-fix.js`, `fix-webm-duration.js`, `webm-meta-lite.mjs` | WebM duration and seek support |

The included `*.LICENSE` files contain the notices for the bundled WebM libraries. The speech model and Transformers.js load from their respective online sources when transcription starts.
