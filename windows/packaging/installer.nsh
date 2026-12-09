; 噜噜桌宠 NSIS 定制（electron-builder 的 include）。文件必须是带 BOM 的 UTF-8，NSIS 才按 Unicode 读中文。

; 只给当前用户安装（%LOCALAPPDATA%\Programs），跳过「为所有用户 / 只为我」那一页，从不要管理员权限。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "安装噜噜桌宠"
  !define MUI_WELCOMEPAGE_TEXT "噜噜和噜妹会站在你的桌面上，和 TA 的桌宠互相串门、传话。$\r$\n$\r$\n只装给当前这个 Windows 用户，不需要管理员权限，也不需要另外安装 Node.js 或运行库。$\r$\n$\r$\n点「下一步」开始安装。"
  !insertmacro MUI_PAGE_WELCOME
!macroend

; 完成页：「现在运行」+「在桌面上放快捷方式」（可选）。
!macro customFinishPage
  Function StartApp
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  FunctionEnd
  Function AddDesktopLink
    CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"
  FunctionEnd
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "现在运行噜噜桌宠"
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "在桌面上放一个快捷方式"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION "AddDesktopLink"
  !insertmacro MUI_PAGE_FINISH
!macroend

; 卸载（覆盖安装新版本时不算卸载：${isUpdated}，什么都不问、不删）：
; 删桌面快捷方式和开机启动项；问要不要连聊天记录、配对信息一起删。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    ; 开机启动：HKCU\...\Run 里的 LuluPet.Windows（每个 profile 一条 LuluPet.Windows.<profile>）
    StrCpy $R2 0
    lulu_run_loop:
      EnumRegValue $R3 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R2
      StrCmp $R3 "" lulu_run_done
      StrCpy $R4 $R3 15
      ${if} $R4 == "LuluPet.Windows"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R3
      ${else}
        IntOp $R2 $R2 + 1
      ${endif}
      Goto lulu_run_loop
    lulu_run_done:

    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "要不要把聊天记录、配对信息和设置也一起删掉？$\r$\n$\r$\n选「否」会保留它们，以后重新安装还能接着用。$\r$\n选「是」会彻底删除（在 %APPDATA%\LuluPet-Windows），不能恢复。" /SD IDNO IDNO lulu_keep_data
      SetShellVarContext current
      RMDir /r "$APPDATA\LuluPet-Windows"
      FindFirst $R5 $R6 "$APPDATA\LuluPet-Windows-*"
      lulu_profile_loop:
        StrCmp $R6 "" lulu_profile_done
        RMDir /r "$APPDATA\$R6"
        FindNext $R5 $R6
        Goto lulu_profile_loop
      lulu_profile_done:
      FindClose $R5
      RMDir /r "$APPDATA\${APP_FILENAME}"
      !ifdef APP_PRODUCT_FILENAME
        RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
      !endif
    lulu_keep_data:
  ${endIf}
!macroend
