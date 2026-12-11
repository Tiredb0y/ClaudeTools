Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
Name "CloudTools"
OutFile "${OUTPUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\CloudTools"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "0.2.2.0"
VIAddVersionKey /LANG=1033 "ProductName" "CloudTools"
VIAddVersionKey /LANG=1033 "FileVersion" "0.2.2"
VIAddVersionKey /LANG=1033 "ProductVersion" "0.2.2"
VIAddVersionKey /LANG=1033 "FileDescription" "CloudTools per-user Setup"
VIAddVersionKey /LANG=1033 "LegalCopyright" "CloudTools contributors"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
Var Mode
Var Params
Var Result
Var StartMenuOwned
Var DesktopOwned
Function .onInit
 SetShellVarContext current
 SetRegView 64
 StrCpy $INSTDIR "$LOCALAPPDATA\Programs\CloudTools"
 StrCpy $Mode "interactive"
 ${GetParameters} $Params
 ClearErrors
 ${GetOptions} $Params "/P" $Result
 ${IfNot} ${Errors}
  StrCpy $Mode "unattended"
 ${EndIf}
 ClearErrors
 ${GetOptions} $Params "/UPDATE" $Result
 ${IfNot} ${Errors}
  StrCpy $Mode "unattended"
 ${EndIf}
 IfSilent 0 +2
 StrCpy $Mode "unattended"
FunctionEnd
Section "CloudTools"
 ; NSIS /D overrides cannot change the approved path, including silent mode.
 StrCpy $INSTDIR "$LOCALAPPDATA\Programs\CloudTools"
 InitPluginsDir
 SetOutPath "$PLUGINSDIR"
 File /oname=CloudToolsInstallerGuard.exe "${GUARDPATH}"

 ExecWait '"$PLUGINSDIR\CloudToolsInstallerGuard.exe" --preflight $Mode "$INSTDIR" nsis' $Result
 ${If} $Result != 0
  SetErrorLevel 1603
  Abort "CloudTools preflight failed or consent was declined. No application payload installed."
 ${EndIf}
 ExecWait '"$PLUGINSDIR\CloudToolsInstallerGuard.exe" --validate-shortcut "$SMPROGRAMS\CloudTools\CloudTools.lnk" "$INSTDIR\cloudtools.exe"' $Result
 ${If} $Result != 0
  SetErrorLevel 1603
  Abort "An existing Start Menu CloudTools shortcut is not owned by this installation. No application payload installed."
 ${EndIf}
 ExecWait '"$PLUGINSDIR\CloudToolsInstallerGuard.exe" --validate-shortcut "$DESKTOP\CloudTools.lnk" "$INSTDIR\cloudtools.exe"' $Result
 ${If} $Result != 0
  SetErrorLevel 1603
  Abort "An existing desktop CloudTools shortcut is not owned by this installation. No application payload installed."
 ${EndIf}
 SetOutPath "$INSTDIR"
 File "${PAYLOADROOT}\cloudtools.exe"
 File "${PAYLOADROOT}\agentBridge.mjs"
 File "${PAYLOADROOT}\index.mjs"
 File "${PAYLOADROOT}\terminal.mjs"
 File "${PAYLOADROOT}\pi-maintenance.exe"
 File "${PAYLOADROOT}\CloudTools-Desktop-Pi-Bridge-0.1.3.mcpb"
 File "${PAYLOADROOT}\LICENSE"
 File /oname=CloudToolsInstallerGuard.exe "${GUARDPATH}"
 SetOutPath "$INSTDIR\claude-code"
 File "${PAYLOADROOT}\claude-code\index.mjs"
 File "${PAYLOADROOT}\claude-code\claudeCodeHost.mjs"
 File "${PAYLOADROOT}\claude-code\claudeCodeMcpProxy.mjs"
 WriteUninstaller "$INSTDIR\uninstall.exe"
 WriteRegStr HKCU "Software\cloudtools\CloudTools" "InstallDir" "$INSTDIR"
 WriteRegStr HKCU "Software\cloudtools\CloudTools" "InstallerFormat" "nsis"
 CreateDirectory "$SMPROGRAMS\CloudTools"
 CreateShortCut "$SMPROGRAMS\CloudTools\CloudTools.lnk" "$INSTDIR\cloudtools.exe" "" "$INSTDIR\cloudtools.exe" 0 SW_SHOWNORMAL "" "CloudTools"
 CreateShortCut "$DESKTOP\CloudTools.lnk" "$INSTDIR\cloudtools.exe" "" "$INSTDIR\cloudtools.exe" 0 SW_SHOWNORMAL "" "CloudTools"
 WriteRegDWORD HKCU "Software\cloudtools\CloudTools" "StartMenuShortcut" 1
 WriteRegDWORD HKCU "Software\cloudtools\CloudTools" "DesktopShortcut" 1
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "DisplayName" "CloudTools"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "DisplayVersion" "0.2.2"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "Publisher" "cloudtools"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "InstallLocation" "$INSTDIR"
 WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "UninstallString" '$\"$INSTDIR\uninstall.exe$\"'
 WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "NoModify" 1
 WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "NoRepair" 1
SectionEnd
Function un.onInit
 SetShellVarContext current
 SetRegView 64
 ${If} $INSTDIR != "$LOCALAPPDATA\Programs\CloudTools"
  SetErrorLevel 1603
  Abort "Refusing uninstall outside the approved per-user path."
 ${EndIf}
 ExecWait '"$INSTDIR\CloudToolsInstallerGuard.exe" --validate-uninstall "$INSTDIR" nsis' $Result
 ${If} $Result != 0
  SetErrorLevel 1603
  Abort "The installation path could not be validated. No files removed."
 ${EndIf}
 ReadRegStr $0 HKCU "Software\cloudtools\CloudTools" "InstallDir"
 ReadRegStr $1 HKCU "Software\cloudtools\CloudTools" "InstallerFormat"
 ${If} $0 != $INSTDIR
 ${OrIf} $1 != "nsis"
  SetErrorLevel 1603
  Abort "Installer ownership could not be established. No files removed."
 ${EndIf}
 ExecWait '"$INSTDIR\CloudToolsInstallerGuard.exe" --validate-shortcut "$SMPROGRAMS\CloudTools\CloudTools.lnk" "$INSTDIR\cloudtools.exe"' $Result
 ${If} $Result != 0
  SetErrorLevel 1603
  Abort "The Start Menu CloudTools shortcut is not owned by this installation. No files removed."
 ${EndIf}
 ExecWait '"$INSTDIR\CloudToolsInstallerGuard.exe" --validate-shortcut "$DESKTOP\CloudTools.lnk" "$INSTDIR\cloudtools.exe"' $Result
 ${If} $Result != 0
  SetErrorLevel 1603
  Abort "The desktop CloudTools shortcut is not owned by this installation. No files removed."
 ${EndIf}
 StrCpy $StartMenuOwned 0
 StrCpy $DesktopOwned 0
 ExecWait '"$INSTDIR\CloudToolsInstallerGuard.exe" --owned-shortcut "$SMPROGRAMS\CloudTools\CloudTools.lnk" "$INSTDIR\cloudtools.exe"' $Result
 ${If} $Result == 0
  StrCpy $StartMenuOwned 1
 ${EndIf}
 ExecWait '"$INSTDIR\CloudToolsInstallerGuard.exe" --owned-shortcut "$DESKTOP\CloudTools.lnk" "$INSTDIR\cloudtools.exe"' $Result
 ${If} $Result == 0
  StrCpy $DesktopOwned 1
 ${EndIf}
FunctionEnd
Section "Uninstall"
 ; Exact installer payload only. No recursive directory removal or user-data cleanup.
 Delete "$INSTDIR\cloudtools.exe"
 Delete "$INSTDIR\agentBridge.mjs"
 Delete "$INSTDIR\index.mjs"
 Delete "$INSTDIR\terminal.mjs"
 Delete "$INSTDIR\pi-maintenance.exe"
 Delete "$INSTDIR\CloudTools-Desktop-Pi-Bridge-0.1.3.mcpb"
 Delete "$INSTDIR\LICENSE"
 Delete "$INSTDIR\claude-code\index.mjs"
 Delete "$INSTDIR\claude-code\claudeCodeHost.mjs"
 Delete "$INSTDIR\claude-code\claudeCodeMcpProxy.mjs"
 Delete "$INSTDIR\CloudToolsInstallerGuard.exe"
 Delete "$INSTDIR\uninstall.exe"
 ${If} $StartMenuOwned == 1
  Delete "$SMPROGRAMS\CloudTools\CloudTools.lnk"
  RMDir "$SMPROGRAMS\CloudTools"
 ${EndIf}
 ${If} $DesktopOwned == 1
  Delete "$DESKTOP\CloudTools.lnk"
 ${EndIf}
 RMDir "$INSTDIR\claude-code"
 RMDir "$INSTDIR"
 ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app" "InstallLocation"
 ${If} $0 == $INSTDIR
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.cloudtools.app"
 ${EndIf}
 DeleteRegValue HKCU "Software\cloudtools\CloudTools" "InstallDir"
 DeleteRegValue HKCU "Software\cloudtools\CloudTools" "InstallerFormat"
 DeleteRegValue HKCU "Software\cloudtools\CloudTools" "StartMenuShortcut"
 DeleteRegValue HKCU "Software\cloudtools\CloudTools" "DesktopShortcut"
 DeleteRegKey /ifempty HKCU "Software\cloudtools\CloudTools"
SectionEnd
