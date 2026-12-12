// 「我的」页：设备卡片、收藏 / 观看历史（各最多 12 个）、设置入口、设备管理（管理员）、断开连接。
// 设置页：外观、启动时静音、本地数据、清理缓存、服务器连接、检查更新、关于。
// 设备管理：列出 / 新建（显示连接码）/ 查看连接码 / 吊销（点两次）。
import 'dart:io';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'api.dart';
import 'invite.dart';
import 'desktop/state.dart';
import 'desktop/theme.dart';
import 'desktop/update.dart';
import 'feed.dart';
import 'native.dart';
import 'store.dart';
import 'ui.dart';
import 'update.dart';

class ProfilePage extends StatefulWidget {
  const ProfilePage({super.key, required this.api, required this.onSignOut});
  final Api api;
  final VoidCallback onSignOut;
  @override
  State<ProfilePage> createState() => _ProfilePageState();
}

class _ProfilePageState extends State<ProfilePage> {
  bool showHistory = false;
  final cache = <int, Film>{};
  final failed = <int>{};

  Future<void> _fetch(List<int> ids) async {
    for (final id in ids) {
      if (cache.containsKey(id) || failed.contains(id)) continue;
      try {
        final f = await widget.api.detail(id);
        if (mounted) setState(() => cache[id] = f);
      } catch (_) {
        failed.add(id);
      }
    }
  }

  Future<void> _disconnect() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('断开连接？'),
        content: const Text('断开后要重新输入设备连接码。收藏和观看记录保留在本机。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('断开')),
        ],
      ),
    );
    if (ok == true) widget.onSignOut();
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return Scaffold(
      body: ListenableBuilder(
        listenable: Store.i,
        builder: (context, _) {
          final st = Store.i;
          final hist = st.history.take(12).toList();
          final ids = showHistory ? [for (final h in hist) h.id] : st.favs.take(12).toList();
          WidgetsBinding.instance.addPostFrameCallback((_) => _fetch(ids));
          final films = [for (final id in ids) if (cache[id] != null) cache[id]!];
          return ListView(padding: EdgeInsets.fromLTRB(16, pad.top + 8, 16, 120), children: [
            Row(children: [
              const Spacer(),
              IconButton(onPressed: () => pushPage(SettingsPage(api: widget.api, onSignOut: widget.onSignOut)), icon: const Icon(Icons.settings_outlined), tooltip: '设置'),
            ]),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Row(children: [
                  CircleAvatar(radius: 26, child: Text(st.name.isEmpty ? '?' : st.name.characters.first, style: const TextStyle(fontSize: 22))),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(st.name.isEmpty ? '这台设备' : st.name, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
                      const SizedBox(height: 2),
                      Text('这台设备已连接${st.isAdmin ? ' · 管理员' : ''}', style: TextStyle(color: Theme.of(context).hintColor, fontSize: 13)),
                    ]),
                  ),
                  TextButton(onPressed: _disconnect, child: const Text('断开')),
                ]),
              ),
            ),
            if (st.isAdmin)
              ListTile(
                leading: const Icon(Icons.devices_other_rounded),
                title: const Text('设备管理'),
                subtitle: const Text('给新设备生成连接码、吊销旧设备'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () => pushPage(DevicesPage(api: widget.api)),
              ),
            const SizedBox(height: 8),
            Row(children: [
              SegmentedButton<bool>(
                segments: [
                  ButtonSegment(value: false, label: Text('我的收藏 ${st.favs.length}')),
                  ButtonSegment(value: true, label: Text('观看历史 ${st.history.length}')),
                ],
                selected: {showHistory},
                onSelectionChanged: (s) => setState(() => showHistory = s.first),
              ),
              const Spacer(),
              if (showHistory && st.history.isNotEmpty)
                TextButton(
                  onPressed: () async {
                    final ok = await showDialog<bool>(
                      context: context,
                      builder: (ctx) => AlertDialog(
                        title: const Text('清空观看历史？'),
                        content: const Text('续播位置也会一起清掉。'),
                        actions: [
                          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
                          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('清空')),
                        ],
                      ),
                    );
                    if (ok == true) st.clearHistory();
                  },
                  child: const Text('清空'),
                ),
            ]),
            const SizedBox(height: 12),
            if (ids.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 40),
                child: Center(child: Text(showHistory ? '还没有看过的视频' : '还没有收藏\n在播放页右侧点「收藏」', textAlign: TextAlign.center, style: const TextStyle(color: Colors.grey, height: 1.6))),
              )
            else
              GridView.count(
                // 桌面窗口宽：每格大约 200px 宽，列数跟着变
                crossAxisCount: isDesktop ? math.max(3, (MediaQuery.sizeOf(context).width - 300) ~/ 200) : 3,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                mainAxisSpacing: 10,
                crossAxisSpacing: 8,
                childAspectRatio: 0.82,
                children: [
                  for (var i = 0; i < films.length; i++)
                    FilmTile(
                      film: films[i],
                      badge: showHistory ? _histBadge(st.histOf(films[i].id)) : null,
                      onTap: () {
                        final h = st.histOf(films[i].id);
                        pushPage(PlayerPage(
                          api: widget.api,
                          films: films,
                          index: i,
                          title: showHistory ? '观看历史' : '我的收藏',
                          startTime: h != null && !h.finished ? h.t : null,
                        ));
                      },
                    ),
                ],
              ),
          ]);
        },
      ),
    );
  }

  String? _histBadge(Hist? h) {
    if (h == null) return null;
    if (h.finished) return '已看完';
    if (h.t < 3) return null;
    return '看到 ${fmtSec(h.t)}';
  }
}

/* ───────────── 设置 ───────────── */

class SettingsPage extends StatefulWidget {
  const SettingsPage({super.key, required this.api, required this.onSignOut});
  final Api api;
  final VoidCallback onSignOut;
  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  String version = '';
  bool checking = false;

  @override
  void initState() {
    super.initState();
    Native.info().then((i) => mounted ? setState(() => version = '${i['versionName']}') : null);
  }

  Widget _section(String t) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 6),
        child: Text(t, style: TextStyle(color: Theme.of(context).colorScheme.primary, fontSize: 13, fontWeight: FontWeight.w600)),
      );

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('设置')),
      body: ListenableBuilder(
        listenable: Store.i,
        builder: (context, _) {
          final st = Store.i;
          final host = Uri.tryParse(st.server)?.host ?? st.server;
          return ListView(children: [
            _section('外观'),
            SwitchListTile(title: const Text('深色外观'), subtitle: const Text('播放页始终是深色'), value: st.dark, onChanged: st.setDark),
            _section('播放'),
            SwitchListTile(
              title: const Text('启动时静音'),
              subtitle: Text(st.muteOnStartup ? '每次打开都从静音开始' : '记住上次的声音开关'),
              value: st.muteOnStartup,
              onChanged: st.setMuteOnStartup,
            ),
            _section('本地数据'),
            ListTile(title: const Text('收藏和观看记录'), trailing: const Icon(Icons.chevron_right_rounded), onTap: () {
                Navigator.pop(context);
                deskGoTab?.call(2);
              }, subtitle: Text('${st.favs.length} 部收藏 · ${st.history.length} 条观看记录 · 待播 ${st.queue.length} 部')),
            ListTile(
              title: const Text('清理缓存'),
              subtitle: const Text('清掉封面图片缓存；收藏、历史和登录都保留'),
              onTap: () {
                PaintingBinding.instance.imageCache
                  ..clear()
                  ..clearLiveImages();
                toast('缓存已清理');
              },
            ),
            if (st.isAdmin) ...[
              _section('管理'),
              ListTile(
                title: const Text('设备管理'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () => pushPage(DevicesPage(api: widget.api)),
              ),
            ],
            _section('连接'),
            ListTile(
              title: const Text('服务器'),
              subtitle: Text(host),
              trailing: TextButton(onPressed: () => _changeCode(context), child: const Text('更换连接码')),
            ),
            _section('其他'),
            ListTile(
              title: const Text('检查更新'),
              subtitle: Text('当前版本 $version'),
              trailing: checking ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : null,
              onTap: checking
                  ? null
                  : () async {
                      setState(() => checking = true);
                      final r = isDesktop ? await DeskUpdater.check(context, manual: true) : await Updater.check(context, manual: true);
                      if (mounted) setState(() => checking = false);
                      if (r == UpdateResult.upToDate) toast('已经是最新版本（$version）', d: const Duration(seconds: 3));
                      if (r == UpdateResult.failed) toast('检查更新失败，请检查网络', d: const Duration(seconds: 3));
                      if (r == UpdateResult.skipped) toast('正在检查更新，请稍候', d: const Duration(seconds: 3));
                    },
            ),
            ListTile(
              title: const Text('关于'),
              subtitle: Text('$appName Hazel ${isDesktop ? (Platform.isMacOS ? 'macOS' : (Platform.isWindows ? 'Windows' : 'Linux')) : (Platform.isIOS ? 'iPhone' : '安卓')} 版 $version'),
              onTap: () {
                Clipboard.setData(ClipboardData(text: st.server));
                toast('已复制服务器地址');
              },
            ),
          ]);
        },
      ),
    );
  }

  Future<void> _changeCode(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('更换连接码？'),
        content: const Text('会断开当前连接，回到输入连接码的页面。收藏和观看记录保留在本机。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('断开并重新输入')),
        ],
      ),
    );
    if (ok == true) widget.onSignOut();
  }
}

/* ───────────── 设备管理（管理员） ───────────── */

class DevicesPage extends StatefulWidget {
  const DevicesPage({super.key, required this.api});
  final Api api;
  @override
  State<DevicesPage> createState() => _DevicesPageState();
}

class _DevicesPageState extends State<DevicesPage> {
  List<Map>? devices;
  String? self, err;
  late final confirm = ConfirmTap(const Duration(seconds: 6), () => mounted ? setState(() {}) : null);

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    confirm.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final d = await widget.api.devices();
      if (!mounted) return;
      setState(() {
        devices = [for (final x in d['devices'] as List) x as Map];
        self = '${d['self'] ?? ''}';
        err = null;
      });
    } catch (e) {
      if (mounted) setState(() => err = '$e');
    }
  }

  /// 邀请：二维码（手机相机扫）+ 链接（发给对方 / 电脑版粘贴）+ 连接码（手填）
  Future<void> _showCode(String title, Map d) {
    final server = widget.api.server;
    final link = Invite.link(server, '${d['code']}');
    final host = Uri.tryParse(server)?.host ?? '';
    final local = host == 'localhost' || host.startsWith('127.') || host == '::1';
    return showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('邀请「${d['name']}」：用那台手机的相机扫码，或者把链接发给它。', style: const TextStyle(fontSize: 13)),
            const SizedBox(height: 12),
            Center(
              child: Container(
                color: Colors.white,
                padding: const EdgeInsets.all(10),
                child: QrImageView(data: link, size: 200, backgroundColor: Colors.white, key: const Key('invite-qr')),
              ),
            ),
            if (local) ...[
              const SizedBox(height: 8),
              const Text('注意：本机是用 localhost 连的，别的设备用这个地址连不上。请在别的设备上手动填服务器的局域网地址。',
                  style: TextStyle(fontSize: 12, color: Colors.orangeAccent)),
            ],
            const SizedBox(height: 12),
            Text('服务器 ${serverLabel(server)}', style: const TextStyle(color: Colors.grey, fontSize: 13)),
            const SizedBox(height: 4),
            SelectableText('${d['code']}', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600, letterSpacing: 1.5, fontFeatures: [FontFeature.tabularFigures()])),
            const SizedBox(height: 8),
            const Text('这个链接和码相当于钥匙，只发给要邀请的人。', style: TextStyle(fontSize: 12, color: Colors.grey)),
          ]),
        ),
        actions: [
          TextButton(
            onPressed: () {
              Clipboard.setData(ClipboardData(text: '${d['code']}'));
              toast('已复制连接码');
            },
            child: const Text('复制连接码'),
          ),
          TextButton(
            onPressed: () {
              Clipboard.setData(ClipboardData(text: link));
              toast('已复制邀请链接');
            },
            child: const Text('复制邀请链接'),
          ),
          FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('好')),
        ],
      ),
    );
  }

  Future<void> _create() async {
    final name = TextEditingController();
    var admin = false;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: const Text('邀请新设备'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(controller: name, autofocus: true, decoration: const InputDecoration(labelText: '设备名，比如「客厅电视」')),
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: admin,
              onChanged: (v) => set(() => admin = v ?? false),
              title: const Text('管理员'),
              subtitle: const Text('可以管理其他设备'),
            ),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
            FilledButton(
                onPressed: () => name.text.trim().isEmpty ? toast('先给设备起个名字') : Navigator.pop(ctx, true),
                child: const Text('生成邀请')),
          ],
        ),
      ),
    );
    if (ok != true) return;
    try {
      final d = await widget.api.createDevice(name.text.trim(), admin);
      await _load();
      if (mounted) await _showCode('邀请已生成', d);
    } catch (e) {
      toast('$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final ds = devices;
    return Scaffold(
      appBar: AppBar(title: const Text('设备管理')),
      floatingActionButton: FloatingActionButton.extended(onPressed: _create, icon: const Icon(Icons.add_rounded), label: const Text('邀请设备')),
      body: ds == null
          ? Center(child: err == null ? const CircularProgressIndicator() : Column(mainAxisSize: MainAxisSize.min, children: [Text(err!), TextButton(onPressed: _load, child: const Text('重试'))]))
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.only(bottom: 96), children: [
                for (final d in ds)
                  ListTile(
                    leading: Icon(d['admin'] == true ? Icons.admin_panel_settings_outlined : Icons.smartphone_rounded),
                    title: Text('${d['name']}${d['id'] == self ? '（本机）' : ''}'),
                    subtitle: Text('${d['admin'] == true ? '管理员 · ' : ''}连接码尾号 ${d['last4'] ?? ''} · ${'${d['created'] ?? ''}'.split('T').first}'),
                    trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                      TextButton(
                        onPressed: () async {
                          try {
                            final c = await widget.api.deviceCode('${d['id']}');
                            if (mounted) await _showCode('连接码', c);
                          } catch (e) {
                            toast('$e');
                          }
                        },
                        child: const Text('邀请'),
                      ),
                      if (d['id'] != self)
                        TextButton(
                          onPressed: () async {
                            if (!confirm.tap(d['id'] as Object)) return;
                            try {
                              await widget.api.revokeDevice('${d['id']}');
                              toast('已吊销「${d['name']}」');
                              await _load();
                            } catch (e) {
                              toast('$e');
                            }
                          },
                          style: TextButton.styleFrom(foregroundColor: Colors.redAccent),
                          child: Text(confirm.armed == d['id'] ? '再点一次吊销' : '吊销'),
                        ),
                    ]),
                  ),
              ]),
            ),
    );
  }
}
