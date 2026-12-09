!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define EchoStrRep '${UnStrRep}'
!else
  ${StrRep}
  !define EchoStrRep '${StrRep}'
  Var echoAppWasRunning
!endif

!macro customAppRunningMessages
  !ifndef BUILD_UNINSTALLER
    StrCpy $echoAppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "ECHO_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:ECHO_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'Echo', 'Echo (Alpha)', 'Echo (Beta)', 'Echo (Nightly)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "ECHO_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "Echo"
      ${OrIf} $1 == "Echo (Alpha)"
      ${OrIf} $1 == "Echo (Beta)"
      ${OrIf} $1 == "Echo (Nightly)"
        ${EchoStrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${EchoStrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${EchoStrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customInstall
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif

  ${If} ${Silent}
  ${AndIfNot} ${isForceRun}
  ${AndIf} $echoAppWasRunning == 1
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${EndIf}
!macroend
