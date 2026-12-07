!if "${PRODUCT_FILENAME}" == "KoniKoni Test"
  !define KONIKONI_LEGACY_PRODUCT "NextWork Test"
!else
  !define KONIKONI_LEGACY_PRODUCT "NextWork"
!endif

Var koniKoniInstallTarget

!macro PlanKoniKoniInstallPath
  StrCpy $koniKoniInstallTarget ""
  ${GetFileName} "$INSTDIR" $R0
  ${If} $R0 == "${KONIKONI_LEGACY_PRODUCT}"
    ${GetParent} "$INSTDIR" $R1
    StrCpy $koniKoniInstallTarget "$R1\${PRODUCT_FILENAME}"
    System::Call 'kernel32::GetFileAttributesW(w "$koniKoniInstallTarget") i .r0'
    ${If} $0 != -1
      MessageBox MB_OK|MB_ICONEXCLAMATION "The KoniKoni installation folder already exists. No existing installation was changed. Please choose an empty installation folder or contact support." /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro ApplyKoniKoniInstallPath
  ${If} $koniKoniInstallTarget != ""
    StrCpy $INSTDIR "$koniKoniInstallTarget"
    StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}
!macroend
