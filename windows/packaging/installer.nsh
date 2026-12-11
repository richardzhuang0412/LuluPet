; 噜噜桌宠 NSIS 定制（electron-builder 的 include）。文件必须是带 BOM 的 UTF-8，NSIS 才按 Unicode 读中文。

; 只给当前用户安装（默认 %LOCALAPPDATA%\Programs\${APP_FILENAME}，可以在「选择安装位置」页改），跳过「为所有用户 / 只为我」那一页，
; 从不要管理员权限。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "安装噜噜桌宠"
  !define MUI_WELCOMEPAGE_TEXT "噜噜和噜妹会站在你的桌面上，和 TA 的桌宠互相串门、传话。$\r$\n$\r$\n只装给当前这个 Windows 用户，不需要管理员权限，也不需要另外安装 Node.js 或运行库。$\r$\n$\r$\n点「下一步」选择安装位置。"
  !insertmacro MUI_PAGE_WELCOME
  ; 后面是 electron-builder 的「选择安装位置」页（allowToChangeInstallationDirectory；覆盖安装时预填上次的位置），
  ; 它只认 MUI_DIRECTORYPAGE_TEXT_TOP。（不能用 MUI_PAGE_CUSTOMFUNCTION_LEAVE：中间的「安装模式」页会先把它用掉。）
  !ifdef allowToChangeInstallationDirectory
    !define MUI_DIRECTORYPAGE_TEXT_TOP "噜噜桌宠会装在下面这个文件夹里。想装到别处（比如 D 盘）点「浏览」选一个文件夹；所选文件夹名字里没有「${APP_FILENAME}」时，会在里面再建一个「${APP_FILENAME}」文件夹，卸载时只删它。$\r$\n$\r$\n只装给当前用户、不要管理员权限，所以要选你自己能写入的文件夹（C:\Program Files 这类不行）。聊天记录和配对信息不在这里，换位置不影响。"
  !endif
!macroend

; 紧跟在「选择安装位置」页后面的空白页，只用来检查位置（见 luluCheckInstDir）；能写就直接跳过它。
!macro customPageAfterChangeDir
  !ifdef allowToChangeInstallationDirectory
    Page custom luluCheckInstDir
  !endif
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !ifdef allowToChangeInstallationDirectory
      ; 「选择安装位置」页点「安装」以后：这个文件夹当前用户能不能写？（不要管理员权限，C:\Program Files 之类写不进去；
      ; 不查的话，解压文件时会反复失败，最后弹「噜噜桌宠 无法关闭，请手动关闭它」，完全看不懂。）
      ; 试着建文件夹、写一个临时文件，查完把自己新建的空文件夹删掉。能写：Abort = 跳过这个空白页，开始安装；
      ; 写不了：说清楚，再退回「选择安装位置」页（0x408 = WM_NOTIFY_OUTER_NEXT，-1 = 往回一页）。
      Function luluCheckInstDir
        Push $0
        Push $1
        Push $2
        StrCpy $0 "$INSTDIR"            ; $0 = 已经存在的最近一级文件夹
        lulu_dir_up:
          IfFileExists "$0\*.*" lulu_dir_found
          ${GetParent} "$0" $1
          StrCmp $1 "" lulu_dir_bad    ; 一直到盘符都不存在（没有这个盘）
          StrCpy $0 $1
          Goto lulu_dir_up
        lulu_dir_found:
        StrCpy $2 "bad"
        ClearErrors
        CreateDirectory "$INSTDIR"
        IfErrors lulu_dir_cleanup
        FileOpen $1 "$INSTDIR\.lulupet-write-test" w
        IfErrors lulu_dir_cleanup
        FileClose $1
        Delete "$INSTDIR\.lulupet-write-test"
        StrCpy $2 "ok"
        lulu_dir_cleanup:
        StrCpy $1 "$INSTDIR"            ; 从里往外删检查时新建的空文件夹（RMDir 不带 /r：不空不删），到 $0 为止
        lulu_dir_rm:
          StrCmp $1 $0 lulu_dir_rm_done
          RMDir "$1"
          ${GetParent} "$1" $1
          StrCmp $1 "" lulu_dir_rm_done
          Goto lulu_dir_rm
        lulu_dir_rm_done:
        StrCmp $2 "ok" lulu_dir_ok
        lulu_dir_bad:
        MessageBox MB_OK|MB_ICONEXCLAMATION "没法装到这个文件夹：$\r$\n$INSTDIR$\r$\n$\r$\n噜噜桌宠只装给当前用户、不要管理员权限，所以 C:\Program Files 这类需要管理员权限的文件夹（或者不存在的磁盘、只读的位置）写不进去。$\r$\n$\r$\n请换一个你自己能写入的文件夹，比如 D:\Apps 或默认的位置。"
        Pop $2
        Pop $1
        Pop $0
        SendMessage $HWNDPARENT 0x408 -1 0
        Return
        lulu_dir_ok:
        Pop $2
        Pop $1
        Pop $0
        Abort
      FunctionEnd

      ; 「选择安装位置」后面多了上面这个检查页，NSIS 就把这一页的按钮写成「下一步」；其实点了就开始装，改回「安装」。
      ; （.onVerifyInstDir 只在这一页上调用：打开时和每次改路径时。）
      Function .onVerifyInstDir
        Push $0
        GetDlgItem $0 $HWNDPARENT 1
        SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
        Pop $0
      FunctionEnd
    !endif

    ; 覆盖安装时换了位置：旧版本卸载时带 --updated（customUnInstall 什么都不删），开机启动项和桌面快捷方式
    ; 还指着旧位置、已经被删掉的 LuluPet.exe，改成新位置的。指着还存在的 exe 的（比如源码版的 electron.exe）不动。
    Function luluFixMovedInstall
      Push $0
      Push $1
      Push $2
      Push $3
      Push $4
      StrCpy $0 0
      lulu_fix_loop:
        EnumRegValue $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $0
        StrCmp $1 "" lulu_fix_done
        IntOp $0 $0 + 1
        StrCpy $2 $1 15
        StrCmp $2 "LuluPet.Windows" 0 lulu_fix_loop
        ReadRegStr $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $1
        StrCpy $3 $2 1
        StrCmp $3 '"' 0 lulu_fix_loop  ; Electron 写的是 "C:\…\LuluPet.exe" 参数…
        StrCpy $4 1
        lulu_fix_quote:
          StrCpy $3 $2 1 $4
          StrCmp $3 "" lulu_fix_loop
          StrCmp $3 '"' lulu_fix_quote_done
          IntOp $4 $4 + 1
          Goto lulu_fix_quote
        lulu_fix_quote_done:
        IntOp $3 $4 - 1
        StrCpy $3 $2 $3 1               ; 引号里的 exe 路径
        IfFileExists "$3" lulu_fix_loop
        IntOp $4 $4 + 1
        StrCpy $2 $2 "" $4              ; 引号后面的参数（--profile=…）原样保留
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $1 '"$appExe"$2'
        Goto lulu_fix_loop
      lulu_fix_done:
      IfFileExists "$DESKTOP\${SHORTCUT_NAME}.lnk" 0 lulu_fix_desktop_done
        CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"
      lulu_fix_desktop_done:
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd
  !else
    ; 卸载完（覆盖安装时不算）：electron-builder 只删 $INSTDIR（…\${APP_FILENAME}）。用户在「选择安装位置」页选的那一层
    ; （比如 C:\我的 软件\噜噜桌宠）空了也删掉：RMDir 不带 /r，里面还有别的东西就不动。默认位置的上一层 Programs 不碰。
    ; （上一层用字符串算：$INSTDIR 已经删了，GetFullPathName 对不存在的路径返回空。）
    Function un.onUninstSuccess
      ${ifNot} ${isUpdated}
        StrLen $1 "$INSTDIR"
        lulu_parent_loop:
          IntOp $1 $1 - 1
          IntCmp $1 2 lulu_parent_done lulu_parent_done   ; 到「C:\」为止
          StrCpy $2 "$INSTDIR" 1 $1
          StrCmp $2 "\" 0 lulu_parent_loop
        StrCpy $0 "$INSTDIR" $1
        ${if} $0 != "$LOCALAPPDATA\Programs"
          RMDir "$0"
        ${endIf}
        lulu_parent_done:
      ${endIf}
    FunctionEnd
  !endif
!macroend

!macro customInstall
  Call luluFixMovedInstall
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
