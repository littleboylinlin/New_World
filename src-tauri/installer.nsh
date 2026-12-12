LangString nwInvalidDirectory 1033 "Choose a new or empty installation folder, or keep the current installation location. Do not select your library data folder."
LangString nwInvalidDirectory 2052 "请选择新建或空的安装文件夹，或保留当前安装位置。请勿选择书库数据目录。"
LangString nwLaunch 1033 "Launch New World"
LangString nwLaunch 2052 "启动 New World"
LangString nwDesktopShortcut 1033 "Create desktop shortcut"
LangString nwDesktopShortcut 2052 "创建桌面快捷方式"
Var nwCreateStartMenu
Var nwKeepProjectHandler
!define NEW_WORLD_ELECTRON_KEY "Software\4863683c-0789-584a-8114-d6f83946fadf"
!define NEW_WORLD_ELECTRON_PROJECT "New_World Project"

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_FINISHPAGE_RUN_TEXT "$(nwLaunch)"
  !define MUI_FINISHPAGE_RUN_NOTCHECKED
  !undef MUI_FINISHPAGE_SHOWREADME_TEXT
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "$(nwDesktopShortcut)"
  !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!macroend

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $1
  GetFullPathName $INSTDIR "$INSTDIR"
  StrCmp $INSTDIR "" nwInvalid
  StrCpy $0 "$INSTDIR"
  nwCheckProfile:
    StrCmp $0 "$APPDATA\NewWorld" nwInvalid
    ${GetParent} "$0" $1
    StrCmp $1 "" nwCheckContents
    StrCmp $1 $0 nwCheckContents
    StrCpy $0 $1
    Goto nwCheckProfile

  nwCheckContents:
    ReadRegStr $0 HKCU "${NEW_WORLD_ELECTRON_KEY}" "InstallLocation"
    StrCmp $0 "$INSTDIR" 0 nwCheckTauri
    ReadRegDWORD $0 HKCU "${NEW_WORLD_ELECTRON_KEY}" "TauriHandoff"
    StrCmp $0 1 0 nwCheckTauri
    IfFileExists "$INSTDIR\New World.exe" 0 nwCheckTauri
    IfFileExists "$INSTDIR\Uninstall New World.exe" 0 nwCheckTauri
    IfSilent 0 nwDone
    StrCpy $NoShortcutMode 1
    ReadRegStr $0 HKCU "Software\Classes\.newworld" ""
    StrCmp $0 "${NEW_WORLD_ELECTRON_PROJECT}" 0 nwDone
    StrCpy $nwKeepProjectHandler 1
    Goto nwDone
  nwCheckTauri:
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
    StrCmp $0 '$\"$INSTDIR$\"' nwDone
    StrCmp $0 "$INSTDIR" nwDone
  nwCheckEmpty:
    IfFileExists "$INSTDIR\*" 0 nwDone
    FindFirst $0 $1 "$INSTDIR\*"
  nwCheckEntry:
    StrCmp $1 "" nwEmpty
    StrCmp $1 "." nwNextEntry
    StrCmp $1 ".." nwNextEntry
    FindClose $0
    Goto nwInvalid
  nwNextEntry:
    FindNext $0 $1
    Goto nwCheckEntry
  nwEmpty:
    FindClose $0
    Goto nwDone
  nwInvalid:
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(nwInvalidDirectory)" /SD IDOK
    SetErrorLevel 2
    Quit
  nwDone:
  Pop $1
  Pop $0
  ${If} ${Silent}
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $NoShortcutMode <> 1
  ${AndIf} $WixUninstallKey == ""
    StrCpy $nwCreateStartMenu 1
    StrCpy $NoShortcutMode 1
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $nwKeepProjectHandler == 1
    WriteRegStr HKCU "Software\Classes\.newworld" "" "${NEW_WORLD_ELECTRON_PROJECT}"
  ${EndIf}
  ${If} $nwCreateStartMenu == 1
    StrCpy $NoShortcutMode 0
    Call CreateOrUpdateStartMenuShortcut
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    Push $0
    ReadRegStr $0 HKCU "Software\Classes\${NEW_WORLD_ELECTRON_PROJECT}\shell\open\command" ""
    ${If} $0 == '$\"$INSTDIR\new-world.exe$\" $\"%1$\"'
      DeleteRegKey HKCU "Software\Classes\${NEW_WORLD_ELECTRON_PROJECT}"
      DeleteRegValue HKCU "Software\Classes\.newworld\OpenWithProgids" "${NEW_WORLD_ELECTRON_PROJECT}"
      ReadRegStr $0 HKCU "Software\Classes\.newworld" ""
      ${If} $0 == "${NEW_WORLD_ELECTRON_PROJECT}"
        DeleteRegValue HKCU "Software\Classes\.newworld" ""
      ${EndIf}
    ${EndIf}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NewWorldBackground"
    ${If} $0 == '$\"$INSTDIR\new-world.exe$\" --background-login'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NewWorldBackground"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "NewWorldBackground"
    ${EndIf}
    DeleteRegValue HKCU "Software\littleboylinlin\NewWorld" "ElectronBackgroundCommand"
    DeleteRegKey /ifempty HKCU "Software\littleboylinlin\NewWorld"
    DeleteRegKey /ifempty HKCU "Software\littleboylinlin"
    Pop $0
  ${EndIf}
!macroend
