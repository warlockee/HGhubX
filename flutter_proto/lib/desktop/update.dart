// 桌面版更新：和安卓同一个清单 https://get.infer.ing/latest.json，键分别是 "windows" / "macos"：
//   {version, versionCode, url, sha256, size, notes, releasedAt, minVersionCode}
// - Windows：url 是安装程序（Inno Setup）。下好、校验后静默运行（/SILENT），安装完它会把应用重新打开。
// - macOS：url 是 .app 的 zip。下好、校验、解压后，等本应用退出，用新的替换掉当前的 .app，再打开。
//   应用自己下载的文件不带「来自互联网」的隔离标记，所以更新后不会再弹「无法验证开发者」。
// 自动检查：启动 8 秒后一次，之后每 6 小时；「以后再说」对这个版本 24 小时内不再提示。发版脚本：scripts/desktop/release.mjs
import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:window_manager/window_manager.dart';

import '../update.dart';

class DeskUpdater {
  static bool _open = false;
  static Timer? _timer;

  static String? get key => Platform.isWindows ? 'windows' : (Platform.isMacOS ? 'macos' : null);

  static Future<String> currentVersion() async => (await PackageInfo.fromPlatform()).version;

  static Future<int> _currentCode() async {
    final p = await PackageInfo.fromPlatform();
    final b = int.tryParse(p.buildNumber);
    if (b != null && b > 0) return b;
    final m = RegExp(r'^(\d+)\.(\d+)\.(\d+)').firstMatch(p.version);
    return m == null ? 0 : int.parse(m[1]!) * 1000000 + int.parse(m[2]!) * 1000 + int.parse(m[3]!);
  }

  static Future<UpdateResult> check(BuildContext context, {bool manual = false}) async {
    _timer ??= Timer.periodic(const Duration(hours: 6), (_) {
      if (context.mounted) check(context);
    });
    final k = key;
    if (k == null || _open) return UpdateResult.skipped;
    try {
      final cur = await _currentCode();
      final m = Uri.parse(updateManifest);
      final r = await http.get(m.replace(queryParameters: {'_': '${DateTime.now().millisecondsSinceEpoch}'})).timeout(const Duration(seconds: 10));
      if (r.statusCode != 200) return UpdateResult.failed;
      final rel = Release.parse(r.body, m, key: k);
      if (rel == null || rel.versionCode <= cur) return UpdateResult.upToDate;
      final forced = cur < rel.minVersionCode;
      final p = await SharedPreferences.getInstance();
      if (!manual && !forced && p.getInt('update_snoozed') == rel.versionCode &&
          DateTime.now().millisecondsSinceEpoch < (p.getInt('update_snoozed_until') ?? 0)) {
        return UpdateResult.skipped;
      }
      if (!context.mounted) return UpdateResult.skipped;
      _open = true;
      final curV = await currentVersion();
      if (!context.mounted) return UpdateResult.skipped;
      final later = await showDialog<bool>(context: context, barrierDismissible: false, builder: (_) => _Dialog(rel: rel, forced: forced, cur: curV));
      _open = false;
      if (later == true) {
        await p.setInt('update_snoozed', rel.versionCode);
        await p.setInt('update_snoozed_until', DateTime.now().add(const Duration(hours: 24)).millisecondsSinceEpoch);
      }
      return UpdateResult.shown;
    } catch (_) {
      _open = false;
      return UpdateResult.failed;
    }
  }
}

class _Dialog extends StatefulWidget {
  const _Dialog({required this.rel, required this.forced, required this.cur});
  final Release rel;
  final bool forced;
  final String cur;
  @override
  State<_Dialog> createState() => _DialogState();
}

class _DialogState extends State<_Dialog> {
  double? progress;
  String? err;
  bool installing = false;

  Release get rel => widget.rel;

  Future<void> go() async {
    setState(() {
      progress = 0;
      err = null;
    });
    try {
      final dir = Directory('${(await getTemporaryDirectory()).path}${Platform.pathSeparator}hghubx-update');
      await dir.create(recursive: true);
      final name = Uri.parse(rel.url).pathSegments.last;
      final f = File('${dir.path}${Platform.pathSeparator}$name');
      final req = await http.Client().send(http.Request('GET', Uri.parse(rel.url)));
      if (req.statusCode != 200) throw '下载失败（${req.statusCode}）';
      final sink = f.openWrite();
      var got = 0;
      await for (final chunk in req.stream) {
        sink.add(chunk);
        got += chunk.length;
        if (mounted) setState(() => progress = got / rel.size);
      }
      await sink.close();
      if (got != rel.size || (await sha256.bind(f.openRead()).first).toString() != rel.sha256) {
        await f.delete();
        throw '下载的文件校验不对，请重试';
      }
      setState(() => installing = true);
      if (Platform.isWindows) {
        await Process.start(f.path, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS'], mode: ProcessStartMode.detached);
        await Future.delayed(const Duration(milliseconds: 600));
        await windowManager.destroy();
        exit(0);
      } else if (Platform.isMacOS) {
        await _swapMacApp(f, dir);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          err = '$e';
          progress = null;
          installing = false;
        });
      }
    }
  }

  /// 解压出新的 .app，写一个小脚本：等本进程退出 → 替换 → 打开新的
  Future<void> _swapMacApp(File zip, Directory dir) async {
    final out = Directory('${dir.path}/unpacked');
    if (await out.exists()) await out.delete(recursive: true);
    await out.create();
    final r = await Process.run('/usr/bin/ditto', ['-x', '-k', zip.path, out.path]);
    if (r.exitCode != 0) throw '解压失败';
    final apps = out.listSync().where((e) => e.path.endsWith('.app')).toList();
    if (apps.isEmpty) throw '安装包里没有应用';
    // 当前 .app：可执行文件在 X.app/Contents/MacOS/x
    final exe = Platform.resolvedExecutable;
    final i = exe.indexOf('.app/');
    if (i < 0) throw '找不到当前应用的位置';
    final cur = exe.substring(0, i + 4);
    final script = File('${dir.path}/swap.sh');
    await script.writeAsString('''#!/bin/sh
while kill -0 $pid 2>/dev/null; do sleep 0.3; done
rm -rf "$cur.old"
mv "$cur" "$cur.old" && /usr/bin/ditto "${apps.first.path}" "$cur" && rm -rf "$cur.old" || { rm -rf "$cur"; mv "$cur.old" "$cur"; }
open "$cur"
''');
    await Process.run('/bin/chmod', ['+x', script.path]);
    await Process.start('/bin/sh', [script.path], mode: ProcessStartMode.detached);
    await windowManager.destroy();
    exit(0);
  }

  @override
  Widget build(BuildContext context) {
    final p = progress;
    return AlertDialog(
      title: const Text('发现新版本'),
      content: SizedBox(
        width: 420,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('v${widget.cur} → v${rel.version} · ${(rel.size / 1048576).toStringAsFixed(1)} MB', style: TextStyle(color: Theme.of(context).hintColor)),
          if (rel.notes.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 12), child: Text(rel.notes)),
          if (p != null) ...[
            const SizedBox(height: 16),
            LinearProgressIndicator(value: installing ? null : p.clamp(0, 1)),
            const SizedBox(height: 6),
            Text(installing ? '正在安装，应用会自动重新打开…' : '正在下载 ${(p * 100).clamp(0, 100).toStringAsFixed(0)}%', style: const TextStyle(fontSize: 12)),
          ],
          if (err != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(err!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
        ]),
      ),
      actions: [
        if (!widget.forced && p == null) TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('以后再说')),
        FilledButton(onPressed: p == null ? go : null, child: Text(err != null ? '重试' : '立即更新')),
      ],
    );
  }
}
