; Clash Verge Scale - Windows x64 NSIS Installer Script
; License: GNU General Public License v3.0

Unicode True

!ifndef APP_VERSION
  !define APP_VERSION "2.6.0-scale.1"
!endif
!ifndef VI_VERSION
  !define VI_VERSION "2.6.0.1"
!endif
!ifndef PAYLOAD_DIR
  !error "PAYLOAD_DIR must be defined via /DPAYLOAD_DIR=..."
!endif
!ifndef OUTPUT_EXE
  !error "OUTPUT_EXE must be defined via /DOUTPUT_EXE=..."
!endif
!ifndef ICON_FILE
  !error "ICON_FILE must be defined via /DICON_FILE=..."
!endif
!ifndef LICENSE_FILE
  !error "LICENSE_FILE must be defined via /DLICENSE_FILE=..."
!endif

!define APP_NAME "Clash Verge Scale"
!define APP_PUBLISHER "GamePlayer-404"
!define APP_URL "https://github.com/GamePlayer-404/clash-verge-scale"
!define APP_EXE "clash-verge.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClashVergeScale"

SetCompressor /SOLID lzma
SetCompressorDictSize 32

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUTPUT_EXE}"
InstallDir "$LOCALAPPDATA\Programs\Clash Verge Scale"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show
BrandingText "${APP_NAME} ${APP_VERSION}"

VIProductVersion "${VI_VERSION}"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Installer"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "LegalCopyright" "GNU General Public License v3.0"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "$(DESC_RUN_APP)"

; Installer Pages
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${LICENSE_FILE}"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

; Uninstaller Pages
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

; Languages
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

; Localized Strings
LangString SEC_MAIN_NAME ${LANG_SIMPCHINESE} "Clash Verge Scale 主程序（必需）"
LangString SEC_MAIN_NAME ${LANG_ENGLISH} "Clash Verge Scale Core (Required)"
LangString SEC_MAIN_DESC ${LANG_SIMPCHINESE} "安装 Clash Verge Scale 主程序、Mihomo 内核、Geo 数据库与配套 v2.8.2 服务程序。"
LangString SEC_MAIN_DESC ${LANG_ENGLISH} "Install Clash Verge Scale, Mihomo core, Geo databases, and v2.8.2 service helpers."

LangString SEC_DESKTOP_NAME ${LANG_SIMPCHINESE} "创建桌面快捷方式"
LangString SEC_DESKTOP_NAME ${LANG_ENGLISH} "Create Desktop Shortcut"
LangString SEC_DESKTOP_DESC ${LANG_SIMPCHINESE} "在桌面创建 Clash Verge Scale 快捷方式。"
LangString SEC_DESKTOP_DESC ${LANG_ENGLISH} "Create a Desktop shortcut for Clash Verge Scale."

LangString SEC_STARTMENU_NAME ${LANG_SIMPCHINESE} "创建开始菜单快捷方式"
LangString SEC_STARTMENU_NAME ${LANG_ENGLISH} "Create Start Menu Shortcuts"
LangString SEC_STARTMENU_DESC ${LANG_SIMPCHINESE} "在开始菜单创建 Clash Verge Scale 与卸载入口。"
LangString SEC_STARTMENU_DESC ${LANG_ENGLISH} "Create Start Menu shortcuts for Clash Verge Scale and Uninstaller."

LangString SEC_PORTABLE_NAME ${LANG_SIMPCHINESE} "启用便携隔离模式（可与原版 Clash Verge 双开共存）"
LangString SEC_PORTABLE_NAME ${LANG_ENGLISH} "Enable Isolated Portable Mode (Coexist with stock Clash Verge)"
LangString SEC_PORTABLE_DESC ${LANG_SIMPCHINESE} "在安装目录写入 .portable 标记：配置保存在安装目录内，自动启用独立命名管道与 17897 端口，不与原版冲突。"
LangString SEC_PORTABLE_DESC ${LANG_ENGLISH} "Create a .portable marker so configs stay inside the install folder with isolated Sidecar pipe and port 17897."

LangString DESC_RUN_APP ${LANG_SIMPCHINESE} "立即启动 ${APP_NAME}"
LangString DESC_RUN_APP ${LANG_ENGLISH} "Launch ${APP_NAME} now"

LangString ERR_X64_ONLY ${LANG_SIMPCHINESE} "此安装包仅支持 64 位 Windows 系统。"
LangString ERR_X64_ONLY ${LANG_ENGLISH} "This installer requires 64-bit Windows."

Var NoSystemTouch

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP|MB_OK "$(ERR_X64_ONLY)"
    Abort
  ${EndIf}

  StrCpy $NoSystemTouch "0"
  ${GetParameters} $R0
  ${GetOptions} $R0 "/NO_SYSTEM_TOUCH" $R1
  IfErrors +2 0
    StrCpy $NoSystemTouch "1"
FunctionEnd

Section "$(SEC_MAIN_NAME)" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"

  File "${PAYLOAD_DIR}\clash-verge.exe"
  File "${PAYLOAD_DIR}\WebView2Loader.dll"
  File "${PAYLOAD_DIR}\verge-mihomo.exe"
  File "${LICENSE_FILE}"

  SetOutPath "$INSTDIR\resources"
  File /r "${PAYLOAD_DIR}\resources\*.*"

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  StrCmp $NoSystemTouch "1" skip_reg 0
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
  skip_reg:
SectionEnd

Section "$(SEC_DESKTOP_NAME)" SecDesktop
  StrCmp $NoSystemTouch "1" skip_desk 0
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  skip_desk:
SectionEnd

Section "$(SEC_STARTMENU_NAME)" SecStartMenu
  StrCmp $NoSystemTouch "1" skip_sm 0
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\Uninstall ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\Uninstall.exe" 0
  skip_sm:
SectionEnd

Section /o "$(SEC_PORTABLE_NAME)" SecPortable
  FileOpen $0 "$INSTDIR\.portable" w
  FileWrite $0 "portable=true$\r$\n"
  FileClose $0
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "$(SEC_MAIN_DESC)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "$(SEC_DESKTOP_DESC)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecStartMenu} "$(SEC_STARTMENU_DESC)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecPortable} "$(SEC_PORTABLE_DESC)"
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  Delete "$INSTDIR\clash-verge.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\verge-mihomo.exe"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\.portable"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR\resources"
  RMDir "$INSTDIR"

  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"
  DeleteRegKey HKCU "${UNINST_KEY}"
SectionEnd