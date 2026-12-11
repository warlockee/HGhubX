// 应用内更新：启动时查 get.infer.ing 上的清单，有新版就下载、校验 sha256、交给系统安装器。
// 清单格式与现役应用的 latest.json 相同，但走单独的地址（包名不同，互不干扰）：
//   https://get.infer.ing/flutter/latest.json → {"android": {version, versionCode, url, sha256, size, notes, minVersionCode}}
// 发版脚本：scripts/android/release-flutter.mjs
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

const updateManifest = String.fromEnvironment('HG_UPDATE', defaultValue: 'https://get.infer.ing/flutter/latest.json');
const _ch = MethodChannel('hghubx/update');

class Release {
  Release(this.version, this.versionCode, this.url, this.sha256, this.size, this.notes, this.minVersionCode);
  final String version, url, sha256, notes;
  final int versionCode, size, minVersionCode;

  /// 解析清单；字段不对或下载地址不在清单同一站点（https）下，一律当作没有更新。
  static Release? parse(String body, Uri manifest) {
    final j = jsonDecode(body);
    final a = j is Map ? j['android'] : null;
    if (a is! Map) return null;
    final code = a['versionCode'], size = a['size'], sha = a['sha256'], url = a['url'], ver = a['version'];
    if (code is! int || size is! int || sha is! String || url is! String || ver is! String) return null;
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(sha)) return null;
    final u = manifest.resolve(url);
    if (u.scheme != 'https' || u.host != manifest.host) return null;
    final min = a['minVersionCode'];
    return Release(ver, code, u.toString(), sha, size, (a['notes'] ?? '').toString(), min is int ? min : 0);
  }
}

class Updater {
  static bool _checked = false;

  /// 每次启动查一次；没网、清单坏了都静默跳过。
  static Future<void> check(BuildContext context) async {
    if (_checked || !Platform.isAndroid) return;
    _checked = true;
    try {
      final info = Map<String, dynamic>.from(await _ch.invokeMethod('getInfo'));
      final cur = (info['versionCode'] as num).toInt();
      final m = Uri.parse(updateManifest);
      final r = await http.get(m, headers: {'Cache-Control': 'no-cache'}).timeout(const Duration(seconds: 10));
      if (r.statusCode != 200) return;
      final rel = Release.parse(utf8.decode(r.bodyBytes), m);
      if (rel == null || rel.versionCode <= cur || !context.mounted) return;
      await showDialog(
        context: context,
        barrierDismissible: false,
        builder: (_) => _UpdateDialog(rel: rel, dir: info['dir'] as String, forced: cur < rel.minVersionCode),
      );
    } catch (_) {
      // 查更新失败不影响使用
    }
  }
}

class _UpdateDialog extends StatefulWidget {
  const _UpdateDialog({required this.rel, required this.dir, required this.forced});
  final Release rel;
  final String dir;
  final bool forced;
  @override
  State<_UpdateDialog> createState() => _UpdateDialogState();
}

class _UpdateDialogState extends State<_UpdateDialog> {
  double? progress; // null = 还没开始
  String? err;
  String? apk; // 下载并校验好的文件
  http.Client? client;

  Future<void> download() async {
    setState(() {
      progress = 0;
      err = null;
    });
    final rel = widget.rel;
    final f = File('${widget.dir}/HGhubX-Flutter-${rel.versionCode}.apk');
    final part = File('${f.path}.part');
    try {
      // 已经下好过就直接用（校验通过才算）
      if (!(await f.exists() && await _sha(f) == rel.sha256)) {
        client = http.Client();
        final res = await client!.send(http.Request('GET', Uri.parse(rel.url)));
        if (res.statusCode != 200) throw '下载失败（HTTP ${res.statusCode}）';
        final out = part.openWrite();
        final hash = AccumulatorSink<Digest>();
        final hasher = sha256.startChunkedConversion(hash);
        var got = 0;
        await for (final chunk in res.stream) {
          out.add(chunk);
          hasher.add(chunk);
          got += chunk.length;
          if (mounted) setState(() => progress = got / rel.size);
        }
        await out.close();
        hasher.close();
        if (got != rel.size || hash.events.single.toString() != rel.sha256) {
          await part.delete();
          throw '安装包校验不通过，请重试';
        }
        await part.rename(f.path);
      }
      // 清掉旧的安装包
      for (final e in Directory(widget.dir).listSync()) {
        if (e.path != f.path) e.deleteSync(recursive: true);
      }
      apk = f.path;
      await install();
    } catch (e) {
      if (mounted) setState(() => err = e is String ? e : '下载失败：$e');
    } finally {
      client?.close();
      client = null;
    }
  }

  Future<void> install() async {
    final info = Map<String, dynamic>.from(await _ch.invokeMethod('getInfo'));
    if (info['canInstall'] != true) {
      if (mounted) setState(() => err = '需要允许「安装未知应用」：点下面的按钮去打开，再回来点安装。');
      return;
    }
    await _ch.invokeMethod('install', {'path': apk});
  }

  static Future<String> _sha(File f) async => (await sha256.bind(f.openRead()).first).toString();

  @override
  void dispose() {
    client?.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final rel = widget.rel;
    final busy = progress != null && apk == null && err == null;
    return PopScope(
      canPop: !widget.forced,
      child: AlertDialog(
        title: Text('有新版本 ${rel.version}'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (rel.notes.isNotEmpty) Text(rel.notes),
          const SizedBox(height: 8),
          Text('大小 ${(rel.size / 1048576).toStringAsFixed(1)} MB', style: const TextStyle(color: Colors.white70, fontSize: 13)),
          if (busy) ...[
            const SizedBox(height: 12),
            LinearProgressIndicator(value: progress),
          ],
          if (err != null) ...[
            const SizedBox(height: 12),
            Text(err!, style: const TextStyle(color: Colors.orangeAccent)),
          ],
        ]),
        actions: [
          if (!widget.forced) TextButton(onPressed: () => Navigator.pop(context), child: const Text('以后再说')),
          if (err != null && err!.contains('安装未知应用'))
            TextButton(onPressed: () => _ch.invokeMethod('openInstallSettings'), child: const Text('去设置')),
          FilledButton(
            onPressed: busy ? null : (apk != null ? install : download),
            child: Text(apk != null ? '安装' : (err != null ? '重试' : '更新')),
          ),
        ],
      ),
    );
  }
}

/// 收集分块哈希的结果（crypto 包只给了 Sink 接口）
class AccumulatorSink<T> implements Sink<T> {
  final events = <T>[];
  @override
  void add(T e) => events.add(e);
  @override
  void close() {}
}
