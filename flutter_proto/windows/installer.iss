; 榛子 Hazel Windows 安装程序（Inno Setup 6）。CI 里构建：iscc /DAppVersion=x.y.z /DSrcDir=<Release 目录> installer.iss
; - 装到当前用户目录（%LOCALAPPDATA%\Programs\Hazel），不要管理员权限：应用内更新可以静默安装、不弹 UAC
; - 应用内更新用 /SILENT 运行它；装完自动重新打开应用
; - AppId 固定，以后的版本原地覆盖
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SrcDir
  #define SrcDir "..\build\windows\x64\runner\Release"
#endif

[Setup]
AppId={{5B51B3DB-C323-4B2B-A82F-C047DA7BA443}
AppName=Hazel
AppVersion={#AppVersion}
AppVerName=Hazel {#AppVersion}
AppPublisher=aimesh
AppPublisherURL=https://get.infer.ing/
DefaultDirName={localappdata}\Programs\Hazel
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=yes
PrivilegesRequired=lowest
OutputBaseFilename=Hazel-{#AppVersion}-setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=runner\resources\app_icon.ico
UninstallDisplayIcon={app}\Hazel.exe
UninstallDisplayName=Hazel 榛子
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
Name: "{userprograms}\Hazel"; Filename: "{app}\Hazel.exe"
Name: "{userdesktop}\Hazel"; Filename: "{app}\Hazel.exe"; Tasks: desktopicon

[Registry]
; hazel:// 邀请链接（点邀请页的「在 App 里打开」）唤起 Hazel；按用户装，写 HKCU
Root: HKCU; Subkey: "Software\Classes\hazel"; ValueType: string; ValueName: ""; ValueData: "URL:Hazel"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\hazel"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\hazel\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\Hazel.exe,0"
Root: HKCU; Subkey: "Software\Classes\hazel\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Hazel.exe"" ""%1"""

[Run]
Filename: "{app}\Hazel.exe"; Description: "{cm:LaunchProgram,Hazel}"; Flags: nowait postinstall
