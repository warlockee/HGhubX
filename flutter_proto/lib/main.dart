// 榛子 Hazel（Flutter）：安卓 / iPhone / Windows / macOS 一套代码。
// 外壳：输码登录 → 三个标签（首页信息流 / 搜索 / 我的）；返回键链；启动后的崩溃上报和更新检查。
// 各部分：api.dart 接口 · store.dart 本地状态与旧版迁移 · feed.dart 信息流与播放器 · home.dart 首页 ·
// library.dart 片库与队列 · search.dart 搜索 · profile.dart 我的 / 设置 / 设备管理 · subtitles.dart 字幕 ·
// update.dart 应用内更新 · crash.dart 崩溃上报 · native.dart 原生通道
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'api.dart';
import 'crash.dart';
import 'desktop/shell.dart';
import 'desktop/smoke.dart';
import 'desktop/theme.dart';
import 'feed.dart';
import 'home.dart';
import 'invite.dart';
import 'links.dart';
import 'logo.dart';
import 'native.dart';
import 'profile.dart';
import 'search.dart';
import 'store.dart';
import 'ui.dart';
import 'update.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (isDesktop) {
    await deskInit();
  } else {
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  }
  await Store.i.load();
  await smokeLogin();
  Api.onAuthLost = () => Store.i.signOut(notice: '这台设备的连接码已失效，请重新输入');
  if (!isDesktop) Native.orientation('portrait');
  runApp(const App());
  Links.init();
}

class App extends StatelessWidget {
  const App({super.key});
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Store.i,
    builder: (_, __) => MaterialApp(
      title: appName,
      navigatorKey: navKey,
      debugShowCheckedModeBanner: false,
      theme: isDesktop ? buildDeskTheme(Store.i.dark) : buildTheme(Store.i.dark),
      home: const Gate(),
    ),
  );
}

/// 有会话就进主界面，没有就输码
class Gate extends StatelessWidget {
  const Gate({super.key});
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Store.i,
    builder: (_, __) {
      final api = Store.i.api;
      if (isDesktop) {
        return api == null
            ? Scaffold(
                body: Column(
                  children: const [
                    DeskTitleBar(),
                    Expanded(child: LoginPage()),
                  ],
                ),
              )
            : DeskShell(key: ValueKey(api.token), api: api);
      }
      return api == null ? const LoginPage() : Shell(key: ValueKey(api.token), api: api);
    },
  );
}

/* ───────────── 输入连接码 ───────────── */

class LoginPage extends StatefulWidget {
  const LoginPage({super.key});
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final ctl = TextEditingController();
  String? err;
  bool busy = false;
  /// 要连的服务器：上次连的；邀请链接里带了就换成链接里的；商店版第一次打开是空的，要用户填
  String server = Store.i.server;

  @override
  void initState() {
    super.initState();
    err = Store.i.gateNotice;
    Store.i.addListener(_takeInvite);
    WidgetsBinding.instance.addPostFrameCallback((_) => _takeInvite());
  }

  @override
  void dispose() {
    Store.i.removeListener(_takeInvite);
    ctl.dispose();
    super.dispose();
  }

  /// 从外面（点了邀请链接）送进来的邀请：填好直接连
  void _takeInvite() {
    final inv = Store.i.pendingInvite;
    if (inv == null || !mounted) return;
    Store.i.pendingInvite = null;
    _apply(inv);
    submit();
  }

  void _apply(Invite inv) {
    setState(() {
      if (inv.server != null) server = inv.server!;
      ctl.text = inv.formatted;
      err = null;
    });
  }

  static String _fmt(String raw) {
    final b = StringBuffer();
    for (var i = 0; i < raw.length && i < 12; i++) {
      if (i == 4 || i == 8) b.write('-');
      b.write(raw[i]);
    }
    return b.toString();
  }

  Future<void> submit() async {
    final code = Invite.normCode(ctl.text);
    if (busy) return;
    if (server.isEmpty) {
      setState(() => err = '先填写服务器地址（点上面的「更改」）');
      return;
    }
    if (code.length != 12) {
      setState(() => err = '连接码是 12 位字母和数字');
      return;
    }
    setState(() {
      busy = true;
      err = null;
    });
    final a = Api(server);
    try {
      await a.login(_fmt(code));
      Map user = const {};
      try {
        user = await a.me();
      } catch (_) {}
      Store.i.signedIn(a, user);
    } catch (e) {
      if (mounted) setState(() => err = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> paste() async {
    final d = await Clipboard.getData('text/plain');
    final inv = Invite.parse(d?.text);
    if (inv == null) {
      toast('剪贴板里没有邀请链接或连接码');
      return;
    }
    _apply(inv);
    submit();
  }

  Future<void> _editServer() async {
    final c = TextEditingController(text: server);
    final v = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('服务器地址'),
        content: TextField(
          controller: c,
          autofocus: true,
          keyboardType: TextInputType.url,
          autocorrect: false,
          decoration: const InputDecoration(hintText: '例如 http://192.168.1.10:17680', helperText: '自己架的服务器：地址在服务器的设置页上'),
          onSubmitted: (t) => Navigator.pop(ctx, t),
        ),
        actions: [
          if (builtinServer.isNotEmpty && server != builtinServer)
            TextButton(onPressed: () => Navigator.pop(ctx, builtinServer), child: const Text('恢复默认')),
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, c.text), child: const Text('好')),
        ],
      ),
    );
    if (v == null) return;
    final n = Invite.normServer(v);
    if (n == null) {
      toast('地址不对：要以 http:// 或 https:// 开头');
      return;
    }
    setState(() {
      server = n;
      err = null;
    });
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Align(alignment: Alignment.centerLeft, child: HazelLockup(size: 60)),
                const SizedBox(height: 20),
                Text('点管理员发来的邀请链接会自动连上；也可以粘贴邀请链接，或手动输入连接码。', style: TextStyle(color: Theme.of(context).hintColor, height: 1.5)),
                const SizedBox(height: 16),
                Row(children: [
                  Icon(Icons.dns_outlined, size: 18, color: Theme.of(context).hintColor),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(server.isEmpty ? '还没有填写服务器' : serverLabel(server),
                        key: const Key('server'), overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
                  ),
                  TextButton(onPressed: busy ? null : _editServer, child: const Text('更改')),
                ]),
                const SizedBox(height: 8),
                TextField(
                  key: const Key('code'),
                  controller: ctl,
                  autofocus: true,
                  textCapitalization: TextCapitalization.characters,
                  textInputAction: TextInputAction.go,
                  autocorrect: false,
                  enableSuggestions: false,
                  style: const TextStyle(fontSize: 20, letterSpacing: 1.5),
                  inputFormatters: [
                    TextInputFormatter.withFunction((o, n) {
                      // 直接把整条邀请链接粘进输入框：取出服务器地址和码
                      final inv = n.text.contains('://') ? Invite.parse(n.text) : null;
                      if (inv?.server != null) scheduleMicrotask(() => mounted ? setState(() => server = inv!.server!) : null);
                      final t = _fmt(inv?.code ?? Invite.normCode(n.text));
                      return TextEditingValue(
                        text: t,
                        selection: TextSelection.collapsed(offset: t.length),
                      );
                    }),
                  ],
                  onChanged: (_) {
                    if (err != null) setState(() => err = null);
                  },
                  onSubmitted: (_) => submit(),
                  decoration: InputDecoration(
                    border: const OutlineInputBorder(),
                    labelText: '连接码',
                    hintText: 'XXXX-XXXX-XXXX',
                    errorText: err,
                    errorMaxLines: 3,
                    suffixIcon: IconButton(onPressed: paste, icon: const Icon(Icons.content_paste_rounded), tooltip: '粘贴邀请链接'),
                  ),
                ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: busy ? null : submit,
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                  child: Text(busy ? '连接中…' : '连接'),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

/* ───────────── 主界面：三个标签 ───────────── */

class Shell extends StatefulWidget {
  const Shell({super.key, required this.api});
  final Api api;
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  int tab = 0;
  final home = HomeController();
  final searchFocus = FocusNode();
  DateTime? _backAt;
  Timer? _updTimer;

  @override
  void initState() {
    super.initState();
    playInHome = (f) {
      navKey.currentState?.popUntil((r) => r.isFirst);
      setState(() => tab = 0);
      home.playNow(f);
    };
    // 每次启动：刷新名字 / 管理员身份；4 秒后发崩溃报告；6 秒后查更新（之后每 6 小时）
    widget.api.me().then((u) {
      Store.i.name = '${u['nickname'] ?? u['username'] ?? Store.i.name}';
      Store.i.isAdmin = u['is_admin'] == true;
      Store.i.changed();
    }, onError: (_) {});
    Timer(const Duration(seconds: 4), CrashReport.sendOnce);
    Timer(const Duration(seconds: 6), _checkUpdate);
    _updTimer = Timer.periodic(const Duration(hours: 6), (_) => _checkUpdate());
  }

  void _checkUpdate() {
    final ctx = navKey.currentContext;
    if (ctx != null && mounted) Updater.check(ctx);
  }

  @override
  void dispose() {
    _updTimer?.cancel();
    searchFocus.dispose();
    playInHome = null;
    super.dispose();
  }

  void _goSearch() {
    setState(() => tab = 1);
    WidgetsBinding.instance.addPostFrameCallback((_) => searchFocus.requestFocus());
  }

  Future<void> _signOut() async {
    navKey.currentState?.popUntil((r) => r.isFirst);
    await widget.api.logout();
    Store.i.signOut();
  }

  @override
  Widget build(BuildContext context) {
    const barH = 60.0;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (did, _) async {
        if (did) return;
        // 播放页先处理（退出全屏等）；它没用掉才轮到这里
        await Future<void>.delayed(Duration.zero);
        if (backJustConsumed) return;
        // 返回键：先回首页；在首页再按一次（3.5 秒内）退出
        if (tab == 1 && (searchBack?.call() ?? false)) return;
        if (tab != 0) {
          setState(() => tab = 0);
          return;
        }
        final now = DateTime.now();
        if (_backAt != null && now.difference(_backAt!) < const Duration(milliseconds: 3500)) {
          SystemNavigator.pop();
        } else {
          _backAt = now;
          toast('再按一次返回键退出');
        }
      },
      child: ValueListenableBuilder<bool>(
        valueListenable: fullscreenOn,
        builder: (context, full, _) => Scaffold(
          backgroundColor: Colors.black,
          resizeToAvoidBottomInset: false,
          body: Stack(
            fit: StackFit.expand,
            children: [
              ValueListenableBuilder<int>(
                valueListenable: pageDepth,
                builder: (_, depth, __) => IndexedStack(
                  index: tab,
                  children: [
                    HomePage(api: widget.api, active: tab == 0 && depth == 0, bottomInset: barH, onSearch: _goSearch, controller: home),
                    SearchPage(api: widget.api, focus: searchFocus),
                    ProfilePage(api: widget.api, onSignOut: _signOut),
                  ],
                ),
              ),
              if (!full)
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  child: _TabBar(tab: tab, onTab: (t) => setState(() => tab = t), height: barH, overVideo: tab == 0),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 底部标签栏：首页压在视频上时是半透明深色
class _TabBar extends StatelessWidget {
  const _TabBar({required this.tab, required this.onTab, required this.height, required this.overVideo});
  final int tab;
  final void Function(int) onTab;
  final double height;
  final bool overVideo;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final bg = overVideo ? Colors.black.withValues(alpha: 0.35) : cs.surfaceContainer;
    final fg = overVideo ? Colors.white : cs.onSurface;
    const items = [
      (Icons.play_circle_outline_rounded, Icons.play_circle_rounded, '首页'),
      (Icons.search_rounded, Icons.search_rounded, '搜索'),
      (Icons.person_outline_rounded, Icons.person_rounded, '我的'),
    ];
    return DecoratedBox(
      decoration: BoxDecoration(
        color: bg,
        border: Border(top: BorderSide(color: overVideo ? Colors.white12 : cs.outlineVariant, width: 0.5)),
      ),
      child: SafeArea(
        top: false,
        child: SizedBox(
          height: height,
          child: Row(
            children: [
              for (var i = 0; i < items.length; i++)
                Expanded(
                  child: InkWell(
                    onTap: () => onTab(i),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(tab == i ? items[i].$2 : items[i].$1, color: tab == i ? fg : fg.withValues(alpha: 0.6)),
                        const SizedBox(height: 2),
                        Text(
                          items[i].$3,
                          style: TextStyle(
                            fontSize: 11,
                            color: tab == i ? fg : fg.withValues(alpha: 0.6),
                            fontWeight: tab == i ? FontWeight.w600 : FontWeight.normal,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
