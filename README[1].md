# Lowest Cost Smart Board

An offline-first classroom board prototype designed to reuse a projector, an existing computer, and (optionally) an IR-sensitive webcam with a switched IR pen. The demo is built with plain HTML, CSS, and JavaScript, so it opens directly in VS Code and has no package-install step.

## Run it in VS Code

1. Open this folder in VS Code: `outputs/lowest-cost-smart-board`.
2. Open **Terminal → New Terminal**.
3. Start the local web server with Node.js:

   ```sh
   node server.js
   ```

4. Open the URL printed in the terminal (normally `http://localhost:8000/`; if that port is busy, the server uses `http://localhost:8001/`). Keep the terminal running while using the board.

This serves the project folder you opened in VS Code and needs no package installation. The older `py -m http.server 8000` command also works if Python is installed.

Opening `index.html` directly supports mouse and touch drawing, but camera access requires localhost or HTTPS. The browser may ask for camera permission when you choose **Connect camera**.

## Use the demo

- Write with a mouse or touchscreen, or select the pen, highlighter, or eraser.
- Add pages, change the paper style, undo, and clear the current page.
- Lesson pages and the lesson name save automatically in the current browser on this device. **Export lesson** downloads a JSON backup.
- **Connect camera** opens the webcam locally. Choose an IR-sensitive camera, adjust the brightness threshold, and start calibration. Aim the switched-on IR pen at each red corner target shown on the projected board and capture the point in order: top left, top right, bottom right, bottom left.
- **Shape AI** runs a small k-nearest-neighbor classifier in the browser over geometric features of the last stroke. It offers a line, circle, rectangle, or triangle suggestion. The teacher chooses whether to apply it; original ink can be restored with Undo.
- **Board style** offers warm paper, a dark board, and graph paper. `P`, `H`, and `E` select pen, highlighter, and eraser; `Ctrl+Z` or `Cmd+Z` undoes a stroke.

## Project structure

| File | Purpose |
| --- | --- |
| `index.html` | Accessible board layout, tools, camera setup, and calibration dialogs |
| `styles.css` | Responsive classroom interface |
| `app.js` | Drawing, local save, IR tracking, camera-to-board calibration, and on-device shape ML |
| `service-worker.js` | Caches the app shell so it can reopen offline after the first visit |
| `manifest.webmanifest` | Installable progressive web app metadata |
| `board.svg` | Local app icon |
| `vendor/pptx-renderer/` | Bundled browser-only PowerPoint renderer and license notices |

## Architecture and practical limits

The camera frames are analyzed in the browser and are not recorded or uploaded. The local vision loop downsamples the video, finds compact bright low-saturation regions above a configurable threshold, and maps the detected point to the board with a four-point projective transform. Ambient reflections, a camera that blocks infrared, strong room lighting, or a camera/projector moved after calibration can reduce tracking reliability. A switched IR pen should turn its LED on only while the teacher is writing, so the board knows when a stroke ends.

The prototype uses browser `localStorage` for the lesson and has no cloud accounts, central service, or remote synchronization. Do not treat it as production classroom software until storage limits, school device management, authentication for shared devices, retention rules, accessibility with target hardware, and recovery behavior have been evaluated. No hardware cost or learning-outcome claim is assumed; measure local component prices and conduct classroom trials before making those claims.

## Suggested next engineering steps

1. Benchmark pointer latency, position error, false activations, and dropout rate on the target camera and computer.
2. Add per-classroom profiles so calibration can be restored after a browser restart and invalidated when equipment changes.
3. Add teacher-controlled PDF/image exports and encrypted, institution-managed synchronization only if the deployment requires it.
4. Evaluate handwriting or equation recognition separately across the scripts and subjects that teachers need; preserve the original ink and require teacher confirmation.

## Teacher login and board history

The prototype now has a local teacher account flow. Choose **Create a local account** the first time, then sign in with the same email and password on this browser. Password verifiers are derived with PBKDF2 through the browser Web Crypto API; the password itself is not stored. The login session lasts for the current browser tab/session.

Use **Board history** to search and reopen earlier lessons. Lessons autosave by account in this browser, including the lesson title, pages, ink, and board style. The history keeps the 30 most recently edited lessons. Use **New lesson** to begin a separate teaching session, and **Export lesson** to save a JSON backup.

This remains a front-end demonstration, not production authentication. LocalStorage can be read or changed by someone with access to the browser profile or developer tools. Accounts do not sync across devices, there is no account recovery, and clearing site data removes local accounts and lessons. Do not use it to protect confidential classroom records. A real school deployment needs a server-backed identity provider, access controls, secure storage, backups, and an approved retention policy.

## Presentation, screen sharing, and notes

- **Present** opens the current lesson pages in a full-screen slideshow. Use the arrow buttons or keyboard arrows/Page Up/Page Down to move between pages; Esc exits. Presentation follows the page backgrounds and ink saved in the lesson.
- **Share screen** opens the browser's native screen-capture chooser. Select the browser tab, window, or display to capture; an active status and stop button remain visible while capture is running. The app does not stream to remote participants. Sharing requires a recent browser and localhost or HTTPS.
- **AI notes** accepts lesson text or a teacher-provided transcript and uses a local extractive summarizer to select a short summary, key points, and review questions based on recurring terms. Use **Use current PowerPoint slides** to fill the notes input with text extracted from an open deck. This local feature does not call a generative AI model, verify facts, transcribe audio, or read handwriting. Review the result before class; notes are saved with the lesson and can be copied or downloaded as text.
- **Open PPT** lets you choose a `.pptx` file from the laptop using the file picker and present its slides full-screen. Extracted slide text can also be loaded into AI Notes. Use the navigation arrows or keyboard arrows/Page Up/Page Down; screen capture can be started from the presentation view. The file is read in the browser and is not uploaded. The app supports `.pptx` up to 100 MB; legacy `.ppt` files are not supported. Rendering can differ from PowerPoint for some unsupported effects, fonts, and animations. External media links are blocked.

If a deck cannot be opened, the app now displays the underlying parser error. Confirm the file opens in PowerPoint, then use **File → Save As** and choose **PowerPoint Presentation (.pptx)** before trying again.

The PPTX viewer is bundled locally under `vendor/pptx-renderer` (Apache-2.0; see its license and third-party notices), so it works offline after the app shell is cached. A production AI notes feature would need an approved AI service or an on-device language model, privacy review, and user consent before sending classroom content.
