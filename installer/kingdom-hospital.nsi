; Kingdom Hospital offline hospital system: the Windows installer.
; Built by scripts/installer/build.ts (npm run installer:build):
;   makensis -DVERSION=<x.y.z> -DSTAGE=<stage folder> [-DOUTFILE=<installer file>] installer/kingdom-hospital.nsi
; The installer only unpacks the stage and runs the PC tool (pc\pc.cjs). Everything that can go wrong on a PC (folders, permissions, the
; database, the services, the firewall) is in that tool, which writes install.log, so it can be tested without Windows.
; It holds no secret: the PC makes its own at install and keeps them in C:\ProgramData\Kingdom Hospital\config.

Unicode true

!ifndef VERSION
  !error "Give the version: makensis -DVERSION=<x.y.z> -DSTAGE=<stage folder> installer/kingdom-hospital.nsi"
!endif
!ifndef STAGE
  !error "Give the stage folder: makensis -DVERSION=<x.y.z> -DSTAGE=<stage folder> installer/kingdom-hospital.nsi"
!endif
!ifndef OUTFILE
  !define OUTFILE "${__FILEDIR__}\..\dist\KingdomHospitalOffline-${VERSION}-setup.exe"
!endif

!define NAME "Kingdom Hospital offline hospital system"
!define SERVICE_DB "KingdomHospitalDB"
!define SERVICE_APP "KingdomHospitalApp"
!define SERVICE_ENGINE "KingdomHospitalEngine"
!define REGKEY "Software\Kingdom Hospital"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\KingdomHospitalOffline"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!include "x64.nsh"
!include "nsDialogs.nsh"

Name "${NAME}"
OutFile "${OUTFILE}"
BrandingText "Kingdom Faith Based Hospital"
RequestExecutionLevel admin
ManifestSupportedOS Win10
SetCompressor /SOLID lzma
InstallDir "$PROGRAMFILES64\Kingdom Hospital"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "CompanyName" "Kingdom Faith Based Hospital"
VIAddVersionKey "FileDescription" "${NAME} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Kingdom Faith Based Hospital"

Var Port
Var Addresses
Var DeleteData
Var DeleteBox

; ---------------------------------------------------------------------------------------------------------------------------------------
; Pages
; ---------------------------------------------------------------------------------------------------------------------------------------

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Kingdom Hospital offline hospital system"
!define MUI_WELCOMEPAGE_TEXT "This sets up the offline hospital system on this PC. It keeps a copy of the web app's data here and takes over when the internet is down, so staff can go on working.$\r$\n$\r$\nThe hospital system is inside this installer. The desktop program (about 150 MB) is downloaded from the internet during the setup.$\r$\n$\r$\nThis installer is not signed, so Windows may have said 'unknown publisher' when you started it. That is expected: click 'More info', then 'Run anyway'.$\r$\n$\r$\nClick Install to begin."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Kingdom Hospital is installed"
!define MUI_FINISHPAGE_TEXT "The offline hospital system is running on this PC.$\r$\n$\r$\nStaff on other computers and phones in the hospital open:$\r$\n$Addresses$\r$\n$\r$\nNext, open Kingdom Hospital on this PC and enter the web app login on the setup page.$\r$\n$\r$\nTurn on BitLocker for this drive, so the patients' data stays private if the PC is stolen."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open Kingdom Hospital"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenSetupPage
!define MUI_FINISHPAGE_LINK "Open the staff guide"
!define MUI_FINISHPAGE_LINK_LOCATION "http://localhost:$Port/guide"
!define MUI_FINISHPAGE_NOREBOOTSUPPORT
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.DeleteDataPage un.DeleteDataLeave
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; ---------------------------------------------------------------------------------------------------------------------------------------
; Start
; ---------------------------------------------------------------------------------------------------------------------------------------

Function .onInit
  SetShellVarContext all ; so $APPDATA is C:\ProgramData and the Start Menu folder is for every user

  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "The Kingdom Hospital offline system needs Windows 10 or Windows 11. This PC has an older Windows." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "The Kingdom Hospital offline system needs a 64-bit Windows. This PC has a 32-bit Windows." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}

  SetRegView 64
  ReadRegStr $0 HKLM "${REGKEY}" "ProgramDir"
  ${If} $0 != ""
    StrCpy $INSTDIR $0 ; an update goes into the folder of the first install
  ${EndIf}

  ; An install over a PC that works offline, or is sending its offline work, is refused before anything is stopped.
  ${If} ${FileExists} "$INSTDIR\pc\pc.cjs"
    nsExec::ExecToStack '"$INSTDIR\node\node.exe" "$INSTDIR\pc\pc.cjs" precheck --program "$INSTDIR" --data "$APPDATA\Kingdom Hospital"'
    Pop $0
    Pop $1
    ${If} $0 != 0
      ${If} $1 == ""
        StrCpy $1 "The installer could not check whether this PC is working offline, so it did not change anything."
      ${EndIf}
      MessageBox MB_OK|MB_ICONSTOP "$1" /SD IDOK
      ${If} $0 == 10
        SetErrorLevel 10
      ${Else}
        SetErrorLevel 11
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function OpenSetupPage
  ; Through Explorer, so it opens as the person who is signed in to Windows and not with this installer's administrator rights.
  ${If} ${FileExists} "$INSTDIR\desktop\Kingdom Hospital.exe"
    ; The program starts on the setup page on a PC that has no web app login yet.
    Exec '"$WINDIR\explorer.exe" "$INSTDIR\desktop\Kingdom Hospital.exe"'
  ${Else}
    Exec '"$WINDIR\explorer.exe" "http://localhost:$Port/setup"'
  ${EndIf}
FunctionEnd

; The last line of the tool's install log: what stopped the install, in words. Leaves it on the stack. Uses $R0 to $R3, which nothing keeps.
Function LastLogLine
  StrCpy $R2 ""
  ClearErrors
  FileOpen $R0 "$APPDATA\Kingdom Hospital\logs\install.log" r
  ${IfNot} ${Errors}
    ${Do}
      FileRead $R0 $R1
      ${If} ${Errors}
        ${ExitDo}
      ${EndIf}
      ${Do} ; the line break: the tool ends its lines with LF alone, a text editor may have made them CR LF
        StrCpy $R3 $R1 1 -1
        ${If} $R3 == "$\n"
        ${OrIf} $R3 == "$\r"
          StrCpy $R1 $R1 -1
        ${Else}
          ${ExitDo}
        ${EndIf}
      ${Loop}
      ${If} $R1 != ""
        StrCpy $R2 $R1
      ${EndIf}
    ${Loop}
    FileClose $R0
  ${EndIf}
  Push $R2
FunctionEnd

; The "Kingdom Hospital" icon. Give it the path of the shortcut, without its ending, on the stack. It opens the desktop program. Without the program (it
; could not be downloaded) it opens the system in a window of its own with no address bar: Microsoft Edge (every Windows 10 and 11 PC has it) and
; Google Chrome open an address as an app. When neither is there it makes a plain web shortcut, for the PC's usual browser. Uses $0 and $1 and gives them back.
Function MakeHospitalIcon
  Exch $0
  Push $1
  ${If} ${FileExists} "$INSTDIR\desktop\Kingdom Hospital.exe"
    ; The desktop program.
    Delete "$0.url"
    CreateShortcut "$0.lnk" "$INSTDIR\desktop\Kingdom Hospital.exe" "" "$INSTDIR\kingdom-hospital.ico" 0 SW_SHOWNORMAL "" "Open the Kingdom Hospital system"
    Pop $1
    Pop $0
    Return
  ${EndIf}
  ${If} ${FileExists} "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
    StrCpy $1 "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
  ${ElseIf} ${FileExists} "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
    StrCpy $1 "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
  ${ElseIf} ${FileExists} "$PROGRAMFILES64\Google\Chrome\Application\chrome.exe"
    StrCpy $1 "$PROGRAMFILES64\Google\Chrome\Application\chrome.exe"
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\Google\Chrome\Application\chrome.exe"
    StrCpy $1 "$PROGRAMFILES32\Google\Chrome\Application\chrome.exe"
  ${Else}
    StrCpy $1 ""
  ${EndIf}
  ${If} $1 != ""
    Delete "$0.url" ; a plain shortcut left by an earlier install on a PC that had neither browser
    CreateShortcut "$0.lnk" "$1" "--app=http://localhost:$Port/" "$INSTDIR\kingdom-hospital.ico" 0 SW_SHOWNORMAL "" "Open the Kingdom Hospital system"
  ${Else}
    Delete "$0.lnk"
    WriteINIStr "$0.url" "InternetShortcut" "URL" "http://localhost:$Port/"
    WriteINIStr "$0.url" "InternetShortcut" "IconFile" "$INSTDIR\kingdom-hospital.ico"
    WriteINIStr "$0.url" "InternetShortcut" "IconIndex" "0"
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

; ---------------------------------------------------------------------------------------------------------------------------------------
; Install
; ---------------------------------------------------------------------------------------------------------------------------------------

Section "Install"
  SetOutPath "$INSTDIR"

  DetailPrint "Stopping the Kingdom Hospital services, if they are running"
  nsExec::ExecToLog 'net.exe stop ${SERVICE_ENGINE} /y'
  Pop $0
  nsExec::ExecToLog 'net.exe stop ${SERVICE_APP} /y'
  Pop $0
  nsExec::ExecToLog 'net.exe stop ${SERVICE_DB} /y'
  Pop $0
  ; The desktop program, if someone left it open.
  nsExec::Exec 'taskkill.exe /F /FI "IMAGENAME eq Kingdom Hospital.exe"'
  Pop $0

  ; The program folders are replaced as a whole, so an update leaves no old file behind. The hospital data lives elsewhere and is not touched.
  DetailPrint "Replacing the program files"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\pc"
  RMDir /r "$INSTDIR\sql"
  RMDir /r "$INSTDIR\postgres"
  RMDir /r "$INSTDIR\node"
  ; The downloaded desktop program in $INSTDIR\desktop stays; only the hospital's own files for it are replaced.
  RMDir /r "$INSTDIR\desktop-app"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  SetRegView 64
  WriteRegStr HKLM "${REGKEY}" "ProgramDir" "$INSTDIR"
  WriteRegStr HKLM "${REGKEY}" "Version" "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayName" "${NAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "Publisher" "Kingdom Faith Based Hospital"
  WriteRegStr HKLM "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoRepair" 1

  DetailPrint "Setting up the database, the services and the firewall rule. This takes a few minutes."
  nsExec::ExecToLog '"$INSTDIR\node\node.exe" "$INSTDIR\pc\pc.cjs" install --program "$INSTDIR" --data "$APPDATA\Kingdom Hospital" --version ${VERSION}'
  Pop $0
  ${If} $0 != 0
    Call LastLogLine
    Pop $1
    MessageBox MB_OK|MB_ICONSTOP "The setup stopped.$\r$\n$\r$\n$1$\r$\n$\r$\nThe details are in $APPDATA\Kingdom Hospital\logs\install.log. Nothing that was already on this PC was deleted. When the cause is fixed, run this installer again: it finishes the job." /SD IDOK
    SetErrorLevel 3
    Abort "The setup stopped. The details are in $APPDATA\Kingdom Hospital\logs\install.log."
  ${EndIf}

  ; What the tool found out about this PC: the port the staff guide and the setup page are on, and the addresses to give to staff.
  ReadINIStr $Port "$APPDATA\Kingdom Hospital\config\install-result.ini" "result" "port"
  ReadINIStr $Addresses "$APPDATA\Kingdom Hospital\config\install-result.ini" "result" "addresses"
  ${If} $Port == ""
    StrCpy $Port 80
  ${EndIf}
  ${If} $Addresses == ""
    StrCpy $Addresses "http://localhost:$Port (this PC only)"
  ${EndIf}

  ; The desktop program. The system is already installed and working, so a failure here (no internet, say) is said and passed over.
  DetailPrint "Getting the desktop program (about 150 MB, the first time only). This can take a while on a slow connection."
  nsExec::ExecToLog '"$INSTDIR\node\node.exe" --use-system-ca "$INSTDIR\pc\pc.cjs" desktop --program "$INSTDIR" --data "$APPDATA\Kingdom Hospital" --near "$EXEDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONINFORMATION "The hospital system is installed, but the desktop program could not be downloaded.$\r$\n$\r$\nFor now the Kingdom Hospital icon opens the system in a web browser window. When the internet works, run this setup again to get the program." /SD IDOK
  ${EndIf}

  CreateDirectory "$SMPROGRAMS\Kingdom Hospital"
  WriteINIStr "$SMPROGRAMS\Kingdom Hospital\Setup page.url" "InternetShortcut" "URL" "http://localhost:$Port/setup"
  WriteINIStr "$SMPROGRAMS\Kingdom Hospital\Staff guide.url" "InternetShortcut" "URL" "http://localhost:$Port/guide"
  ; Collect diagnostics: right-click it and choose "Run as administrator", so it can read the PC's settings file.
  CreateShortcut "$SMPROGRAMS\Kingdom Hospital\Collect diagnostics.lnk" "$INSTDIR\node\node.exe" '"$INSTDIR\pc\pc.cjs" diagnose --pause --program "$INSTDIR" --data "$APPDATA\Kingdom Hospital"' "$INSTDIR\node\node.exe" 0
  CreateShortcut "$SMPROGRAMS\Kingdom Hospital\Uninstall.lnk" "$INSTDIR\uninstall.exe"
  ; The icon staff click: on the desktop of every user and in the Start menu. It opens the system in a window of its own, on this PC's address.
  Push "$DESKTOP\Kingdom Hospital"
  Call MakeHospitalIcon
  Push "$SMPROGRAMS\Kingdom Hospital\Kingdom Hospital"
  Call MakeHospitalIcon
SectionEnd

; ---------------------------------------------------------------------------------------------------------------------------------------
; Uninstall
; ---------------------------------------------------------------------------------------------------------------------------------------

Function un.onInit
  SetShellVarContext all
  SetRegView 64
  StrCpy $DeleteData 0 ; a silent uninstall never deletes data

  ${If} ${FileExists} "$INSTDIR\pc\pc.cjs"
    nsExec::ExecToStack '"$INSTDIR\node\node.exe" "$INSTDIR\pc\pc.cjs" precheck --program "$INSTDIR" --data "$APPDATA\Kingdom Hospital"'
    Pop $0
    Pop $1
    ${If} $0 != 0
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$1$\r$\n$\r$\nThe hospital data stays on this PC either way, but uninstalling stops the offline system now.$\r$\n$\r$\nUninstall anyway?" /SD IDYES IDYES go
      Abort
      go:
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.DeleteDataPage
  !insertmacro MUI_HEADER_TEXT "The hospital data" "Choose what happens to the data on this PC."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 36u "The patients' data, the database and the files of offline work are in $APPDATA\Kingdom Hospital. They are kept by default, so installing again carries on where this PC stopped."
  Pop $0
  ${NSD_CreateCheckbox} 0 46u 100% 12u "Also delete the hospital data (cannot be undone)"
  Pop $DeleteBox
  nsDialogs::Show
FunctionEnd

Function un.DeleteDataLeave
  ${NSD_GetState} $DeleteBox $0
  ${If} $0 == ${BST_CHECKED}
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "This deletes ALL the hospital data on this PC: patients, invoices, the database and the saved offline work. It cannot be undone.$\r$\n$\r$\nDelete the data?" /SD IDNO IDYES confirmed
    Abort ; stay on the page; nothing is deleted
    confirmed:
    StrCpy $DeleteData 1
  ${EndIf}
FunctionEnd

Section "Uninstall"
  StrCpy $R0 ""
  ${If} $DeleteData == 1
    StrCpy $R0 " --delete-data"
  ${EndIf}

  nsExec::Exec 'taskkill.exe /F /FI "IMAGENAME eq Kingdom Hospital.exe"'
  Pop $0
  DetailPrint "Removing the services and the firewall rule"
  nsExec::ExecToLog '"$INSTDIR\node\node.exe" "$INSTDIR\pc\pc.cjs" uninstall$R0 --program "$INSTDIR" --data "$APPDATA\Kingdom Hospital"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "The services could not be removed, so nothing was deleted. Look at the lines above, fix the cause and run Uninstall again." /SD IDOK
    SetErrorLevel 3
    Abort "The uninstall stopped; the program files were left in place."
  ${EndIf}

  ; Only what this installer put there, never the whole folder.
  DetailPrint "Removing the program files"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\pc"
  RMDir /r "$INSTDIR\sql"
  RMDir /r "$INSTDIR\postgres"
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\services"
  RMDir /r "$INSTDIR\desktop"
  RMDir /r "$INSTDIR\desktop.new"
  RMDir /r "$INSTDIR\desktop.old"
  RMDir /r "$INSTDIR\desktop-app"
  Delete "$INSTDIR\desktop-pin.json"
  Delete "$INSTDIR\guide.html"
  Delete "$INSTDIR\THIRD-PARTY.txt"
  Delete "$INSTDIR\kingdom-hospital.ico"
  Delete "$INSTDIR\uninstall.exe"
  Delete "$DESKTOP\Kingdom Hospital.lnk"
  Delete "$DESKTOP\Kingdom Hospital.url"
  RMDir "$INSTDIR"
  RMDir /r "$SMPROGRAMS\Kingdom Hospital"
  DeleteRegKey HKLM "${UNINSTKEY}"
  DeleteRegKey HKLM "${REGKEY}"

  ${If} $DeleteData == 1
    DetailPrint "The hospital data was deleted."
  ${Else}
    DetailPrint "The hospital data was kept in $APPDATA\Kingdom Hospital."
  ${EndIf}
SectionEnd
