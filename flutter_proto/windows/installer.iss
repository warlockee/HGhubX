; HGhubX Windows 安装程序（Inno Setup 6）。CI 里构建：iscc /DAppVersion=x.y.z /DSrcDir=<Release 目录> installer.iss
; - 装到当前用户目录（%LOCALAPPDATA%\Programs\HGhubX），不要管理员权限：应用内更新可以静默安装、不弹 UAC
; - 应用内更新用 /SILENT 运行它；装完自动重新打开应用
; - AppId 固定，以后的版本原地覆盖
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SrcDir
  #define SrcDir "..\build\windows\x64\runner\Release"
#endif

[Setup]
AppId={{523B36F4-46DE-46BE-BFD6-D4D371E8B882}
AppName=HGhubX
AppVersion={#AppVersion}
AppVerName=HGhubX {#AppVersion}
AppPublisher=HGhubX
AppPublisherURL=https://get.infer.ing/
DefaultDirName={localappdata}\Programs\HGhubX
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=yes
PrivilegesRequired=lowest
OutputBaseFilename=HGhubX-{#AppVersion}-setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=runner\resources\app_icon.ico
UninstallDisplayIcon={app}\HGhubX.exe
UninstallDisplayName=HGhubX
CloseApplications=force
RestartApplications=no
VersionInfoVersion={#AppVersion}

[Languages]
; 中文语言文件随仓库带着（jrsoftware/issrc Files/Languages），不依赖 runner 上装的 Inno 版本
Name: "zh"; MessagesFile: "ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SrcDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; 换版本时先清掉旧的数据文件（Flutter 资源、插件 dll），免得残留
Type: filesandordirs; Name: "{app}\data"

[Icons]
Name: "{userprograms}\HGhubX"; Filename: "{app}\HGhubX.exe"
Name: "{userdesktop}\HGhubX"; Filename: "{app}\HGhubX.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\HGhubX.exe"; Description: "{cm:LaunchProgram,HGhubX}"; Flags: nowait postinstall

[Code]
// 旧的 Tauri 版（NSIS，卸载信息在 HKCU\...\Uninstall\HGhubX）静默卸掉，免得「应用」列表里有两个 HGhubX。
// 不带 /DELETEAPPDATA：旧版的登录和收藏（%APPDATA% / %LOCALAPPDATA% 下的 com.hghubx.app）保留，新版第一次打开时迁移。
// _?=目录：让 NSIS 卸载程序就地运行（不复制到临时目录再跑），这样才能等它真正结束。
procedure RemoveOldTauriApp();
var
  S, Dir: String;
  Rc: Integer;
begin
  if not RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\HGhubX', 'UninstallString', S) then
    exit;
  S := RemoveQuotes(S);
  Dir := ExtractFileDir(S);
  if (not FileExists(S)) or (CompareText(ExtractFileName(S), 'uninstall.exe') <> 0) then
    exit;
  if CompareText(AddBackslash(Dir), AddBackslash(ExpandConstant('{app}'))) = 0 then
    exit;
  Log('Uninstalling old Tauri app: ' + S);
  if Exec(S, '/S _?=' + Dir, '', SW_HIDE, ewWaitUntilTerminated, Rc) then
  begin
    DeleteFile(S);
    RemoveDir(Dir);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
    RemoveOldTauriApp();
end;
