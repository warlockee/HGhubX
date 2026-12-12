// 深度链接：点邀请页的「在 App 里打开」（hazel://connect?s=…&c=…）把 App 唤起来，直接连那台服务器。
// 安卓 / iOS / macOS 由系统转交；Windows 由安装程序在注册表登记协议，已开着时 main.cpp 把链接转给那个窗口。
import 'dart:async';
import 'dart:io';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';

import 'invite.dart';
import 'store.dart';
import 'ui.dart';

class Links {
  static StreamSubscription<Uri>? _sub;

  static void init() {
    if (!(Platform.isAndroid || Platform.isIOS || Platform.isMacOS || Platform.isWindows)) return;
    // uriLinkStream 也会送出冷启动时的那条链接
    _sub ??= AppLinks().uriLinkStream.listen((u) => handle(u.toString()), onError: (_) {});
  }

  static Future<void> handle(String link) async {
    final inv = Invite.parse(link);
    if (inv == null) return;
    final st = Store.i;
    if (st.api == null) return st.offerInvite(inv);
    final target = inv.server ?? st.server;
    final ctx = navKey.currentContext;
    if (ctx == null) return;
    final same = target == st.server;
    final ok = await showDialog<bool>(
      context: ctx,
      builder: (c) => AlertDialog(
        title: Text(same ? '换一个连接码？' : '连接到 ${serverLabel(target)}？'),
        content: Text(same
            ? '收到一个新的连接码。会断开当前连接，用新的码重新连接。收藏和观看记录保留在本机。'
            : '收到一个邀请。会断开现在连着的 ${serverLabel(st.server)}，改连这台服务器。收藏和观看记录保留在本机。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('连接')),
        ],
      ),
    );
    if (ok != true) return;
    navKey.currentState?.popUntil((r) => r.isFirst);
    st.signOut();
    st.offerInvite(inv);
  }
}
