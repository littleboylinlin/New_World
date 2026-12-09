LangString nwInvalidDirectory 1033 "Choose a new or empty installation folder, or keep the current installation location. Do not select your library data folder."
LangString nwInvalidDirectory 2052 "请选择新建或空的安装文件夹，或保留当前安装位置。请勿选择书库数据目录。"
LangString nwLaunch 1033 "Launch New World"
LangString nwLaunch 2052 "启动 New World"
LangString nwDesktopShortcut 1033 "Create desktop shortcut"
LangString nwDesktopShortcut 2052 "创建桌面快捷方式"
Var nwCreateStartMenu
Var nwBridgeInstall
!define NEW_WORLD_ELECTRON_KEY "Software\4863683c-0789-584a-8114-d6f83946fadf"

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
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
    StrCmp $0 '$\"$INSTDIR$\"' nwDone
    StrCmp $0 "$INSTDIR" nwDone
    ReadRegStr $0 HKCU "${NEW_WORLD_ELECTRON_KEY}" "InstallLocation"
    StrCmp $0 "$INSTDIR" 0 nwCheckEmpty
    ReadRegDWORD $0 HKCU "${NEW_WORLD_ELECTRON_KEY}" "TauriHandoff"
    StrCmp $0 1 0 nwCheckEmpty
    IfFileExists "$INSTDIR\New World.exe" 0 nwCheckEmpty
    IfFileExists "$INSTDIR\Uninstall New World.exe" 0 nwCheckEmpty
    StrCpy $nwBridgeInstall 1
    Goto nwDone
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
  ${If} $nwCreateStartMenu == 1
    StrCpy $NoShortcutMode 0
    Call CreateOrUpdateStartMenuShortcut
  ${EndIf}
  ${If} $nwBridgeInstall == 1
    !insertmacro IsShortcutTarget "$DESKTOP\New World.lnk" "$INSTDIR\New World.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches == 1
      !insertmacro SetShortcutTarget "$DESKTOP\New World.lnk" "$INSTDIR\new-world.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\New World.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    Push $0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NewWorldBackground"
    ${If} $0 == '$\"$INSTDIR\new-world.exe$\" --background-login'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NewWorldBackground"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "NewWorldBackground"
    ${EndIf}
    Pop $0
  ${EndIf}
!macroend
