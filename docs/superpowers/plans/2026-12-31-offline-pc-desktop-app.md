# Offline PC: desktop program (Electron)

**Goal:** the hospital icon opens a real Windows program, `Kingdom Hospital.exe`, instead of a browser window.

**Architecture:** the program is only a window. The three services (database, app, engine) and the front stay as they are, so phones and other computers on the Wi-Fi keep working, and follow/offline behaviour does not change. The web app is not touched.

**Decisions**

- Electron, pinned in `installer/versions.json` (`desktop`), with the same version as the `electron` dev dependency (types only; it has no install script, so web builds download nothing).
- The installer does not carry Electron (about 150 MB). The PC tool downloads it once, during the install, from GitHub with a mirror as second choice, and uses it only if its SHA-256 matches the pinned one. A zip placed next to the setup file is used instead, for a PC with slow internet.
- If the download fails, the install still succeeds and the icon opens the Edge or Chrome window as before. Running the installer again finishes the job.
- The exe is renamed and given the hospital icon and name (`resedit`), so the taskbar and Task Manager do not say "Electron".
- An update keeps `desktop\` and only replaces the program's own files, so Electron is not downloaded again.

**Parts**

| Part | Files | Proof |
|---|---|---|
| Window rules | `lib/desktop/rules.ts` | `tests/desktop-rules.test.ts` |
| Electron main process | `lib/desktop/main.ts` | run on Linux under xvfb against the staged system |
| Safe unzip | `lib/pc/unzip.ts` | `tests/pc-unzip.test.ts` |
| `desktop` command | `lib/pc/desktop.ts`, `lib/pc/brand.ts`, `lib/pc/main.ts` | `tests/pc-desktop.test.ts`; real Windows zip in `installer-tests` |
| Installer | `installer/kingdom-hospital.nsi`, `scripts/installer/stage.ts` | `installer-tests` |

**Window behaviour**

- Opens maximised, one copy only. While the server is not answering it shows "starting up" and retries by itself.
- A PC with no web-app login yet opens on the setup page; otherwise it opens on the sign-in page, not on the public homepage.
- Links to other sites open in the normal browser. Only the PC's own address is shown inside the program.
- Printing and Excel downloads use the Windows dialogs.

**Not covered here:** nothing can be run on Windows from the build machine; the first install on the hospital PC is the first real test of the exe.
