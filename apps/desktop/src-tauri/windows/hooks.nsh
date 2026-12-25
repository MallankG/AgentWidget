; Take our hooks out of the agents' settings when the user uninstalls, but not on an update.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --uninstall'
    Pop $0
  ${EndIf}
!macroend
