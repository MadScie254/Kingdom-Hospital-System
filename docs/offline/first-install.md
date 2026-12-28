# First install on the hospital PC: checklist

This is the checklist for the owner and for whoever installs the offline hospital system on its PC for the first time. Each step says what you should see. If you see something else, stop, and read "If something fails" at the end.

**This is the first real test of the installer.** The services, the folder permissions, the database set-up and the firewall rule have only been run against a recording stand-in on Linux, because Windows was not available when they were written. Expect that something may need a fix, and do the first install on the real PC with time to spare (30 to 60 minutes), not in the middle of a busy day.

## Before you start

- A Windows 10 or 11 PC, 64-bit, that stays on day and night, with 8 GB of free disk space, and an administrator account. A desktop PC on a cable is better than a laptop on Wi-Fi.
- The installer, `KingdomHospitalOffline-<version>-setup.exe`, and the small file next to it, `KingdomHospitalOffline-<version>-setup.exe.sha256`.
- The PC's cloud login. It is made once by the database owner from `docs/offline/pc-role.sql`: the owner reads the statements, then runs them. **Nothing has run them on the real database yet.** The login is a long text that holds a password: type or paste it into the setup page on the PC and nowhere else, never in a message, an e-mail or a ticket.
- An administrator with the web app open on another computer, to watch the numbers.
- Know this: the first copy takes blocks of numbers for the PC. In the web app, the next patient number jumps by 200, the next invoice number by 1000 and the next cash-up number by 100, once. Nothing is lost. There are only gaps.

## The steps

1. **Check the file.** In a Command Prompt on the PC: `certutil -hashfile KingdomHospitalOffline-<version>-setup.exe SHA256`. *Expect:* the same text as in the `.sha256` file. If it differs, the download is damaged: download it again.
2. **Run the installer.** Double-click it. *Expect:* "Windows protected your PC" because the publisher is unknown. Click **More info**, then **Run anyway**, then **Yes** at the administrator question. The welcome page says that Windows will show "unknown publisher". Press Install. *Expect:* a progress list. It takes a few minutes, and the longest part is the database.
3. **The finish page.** *Expect:* the title "Kingdom Hospital is installed", the addresses staff will use on other computers and phones (one with the PC's name, one with its number), a line about BitLocker, a box "Open the setup page" and a link "Open the staff guide". Write the addresses down. If the installer shows an error instead, go to "If something fails".
4. **The services.** Open `services.msc`. *Expect:* three services, all **Automatic** and **Running**, running as **Network Service**: `KingdomHospitalDB`, `KingdomHospitalApp` and `KingdomHospitalEngine`.
5. **The firewall rule.** In a Command Prompt: `netsh advfirewall firewall show rule name=KingdomHospitalPC`. *Expect:* one rule, direction In, action Allow, protocol TCP, the local port 80 (or 8080 when 80 was taken), the remote addresses `LocalSubnet`, and the profiles Domain, Private and Public.
6. **The setup page, on the PC.** Open `http://localhost/setup` (or `http://localhost:8080/setup`). *Expect:* "Set up the offline hospital system on this PC", with a box for the web app's database login. From another computer the same path answers "Not found.": the setup page opens only on the PC itself.
7. **Check the login.** Paste the cloud login, leave the web app's address as it is and press **Check**. *Expect:* "The login works. It signs in as ... on PostgreSQL ... Nothing has been saved yet." If it says something else, the message says what to fix (wrong user or password, no database of that name, no answer from the internet).
8. **Save and copy.** Press **Save and copy**. *Expect:* "Saved. The PC is now making its first copy." The table "What the PC is doing" fills in: "Connected to", then "State" goes from "Making the first copy" to **"Following the web app."**, and "Last copy" shows a time. This can take several minutes. In the web app the next patient, invoice and cash-up numbers have jumped once.
9. **Sign in from a phone on the hospital Wi-Fi.** Open the PC's address from the finish page. *Expect:* the sign-in page, then a normal sign-in with a normal email and password. The banner reads "The internet is working. Use the online hospital system (the web app)." Try to change something: the PC refuses and says to use the web app. In the browser on the PC itself, open `/guide`: the staff guide opens, with the PC's addresses in the first box.
10. **A planned outage.** Do this when work is quiet. Make the PC lose the internet while the phones can still reach it: pull the router's internet cable (the best test). If you cannot, switch the PC's own network off in Windows and use the PC's own browser at `http://localhost` for the rest of this step. Wait 3 minutes. *Expect:* the banner changes to "Offline hospital system: working on the hospital PC, copy from <time>". Sign in and make one clearly named test record, for example a patient called "ZZ TEST OFFLINE". The record is real: it will be sent to the web app, so the owner must be ready to find it there. Wait for one full hour if you also want to see the hourly file in `C:\ProgramData\Kingdom Hospital\offline-changes`. Then switch the network back on. *Expect, within about two minutes:* the banner says "The internet is back. Sending the offline work to the web app. Please wait." and, about a minute later, goes back to the "internet is working" text with "Offline work was sent to the web app at <time>: <n> changes". Open the web app: the test record is there, and the audit trail says "(offline on the hospital PC, <time>)".
11. **Restart the PC.** In Windows, Start, Power, Restart. Do not sign in to Windows afterwards. *Expect:* within about two minutes, from a phone, the PC's page opens (for a short time it says "The hospital system is starting up"), and `services.msc` shows the three services Running.
12. **The diagnostics file.** In the Start menu, open the folder "Kingdom Hospital", right-click **Collect diagnostics** and choose **Run as administrator**. *Expect:* a window that names a file and says "Press Enter to close this window." The file `kingdom-hospital-diagnostics-<date>-<time>.txt` is on the Desktop. Open it. It lists the ports, the services, the names of the settings (never their values), the PC database's state, the free disk space, who may open the data folder and the end of each log. *Check:* use Find to search it for the password of the cloud login. It must not be there.
13. **Optional: update and uninstall.** Run the same installer again: *expect* it to finish without asking anything, and to keep the data, the settings and the three services running. Then uninstall from Windows Settings, Apps, without ticking the box: *expect* the services and the firewall rule to be gone and the folder `C:\ProgramData\Kingdom Hospital` to still be there. Run the installer once more to put it back. Tick "Also delete the hospital data" only on a PC that holds no real data.

## If something fails

The installer stops at the first step that fails and says what to do. Every step can be repeated, so the usual answer is to restart the PC and run the installer again as an administrator. Nothing is deleted from the data folder: the files of a failed attempt are kept next to it in a folder named `data.unfinished-<time>`.

**Read this first:** `C:\ProgramData\Kingdom Hospital\logs\install.log`. Its last line says `failed at "<step>": <the reason>`. The steps, in order, are `folders`, `permissions`, `ports`, `settings`, `database files`, `database service`, `database`, `app services`, `firewall` and `check`.

**The likeliest place is `database files`.** On Windows, `initdb` drops the Administrators rights from its own token, so it cannot write into a folder that only Administrators may use. The installer therefore opens the empty database folder to Authenticated Users for as long as `initdb` runs, then runs `icacls <folder> /reset /T /C /Q` to put every file back under the data folder's own rules. If this step fails, the lines above the failure in `install.log` show the `icacls` and `initdb` commands and what they said. Send those lines back.

Other causes to rule out: an antivirus program that blocks or removes `node.exe` or `postgres.exe` in `C:\Program Files\Kingdom Hospital`; a program that already uses port 80 and port 8080 (step `ports`); not enough free disk space (steps `folders` and `settings`).

**What to send back.** The diagnostics file from step 12 (right-click "Collect diagnostics", Run as administrator) and the file `install.log`. They hold no passwords. **Never send** `pc.env`, `pg-admin.env` or the cloud login.

**To start again cleanly:** uninstall without ticking the box and run the installer again. To remove everything, including the database, tick "Also delete the hospital data": do that only on a PC that holds no real data.

## When it all passes

Tell the owner the result of each step. The installer is published as a GitHub pre-release only when the owner says so.
