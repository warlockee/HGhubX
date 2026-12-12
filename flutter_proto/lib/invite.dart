// 邀请：服务器地址 + 设备连接码。三种写法都认：
//   https://get.infer.ing/join#s=<服务器>&c=<码>   管理员分享出去的链接（二维码里也是它）
//   hazel://connect?s=<服务器>&c=<码>               邀请页「在 App 里打开」唤起的链接
//   hazel://connect?c=<码>、XXXX-XXXX-XXXX          只有码：用当前服务器
import 'api.dart';

const joinBase = 'https://get.infer.ing/join';

class Invite {
  const Invite(this.code, [this.server]);

  /// 12 位，只含大写字母和数字（不带横线）
  final String code;

  /// 规范化后的服务器地址（http/https，不带结尾的 /）；null = 没指定
  final String? server;

  String get formatted => code.replaceAllMapped(RegExp(r'.{4}(?=.)'), (m) => '${m[0]}-');

  /// 管理员分享给新设备的链接：参数放在 # 后面，下载站的服务器收不到
  static String link(String server, String code) =>
      '$joinBase#s=${Uri.encodeComponent(normServer(server) ?? server)}&c=${normCode(code)}';

  static String normCode(String s) => s.toUpperCase().replaceAll(RegExp(r'[^A-Z0-9]'), '');

  /// 用户手填的地址：没写协议就当 https（填的是局域网 IP 就当 http）；只认 http/https
  static String? normServer(String? s) {
    var t = (s ?? '').trim();
    if (t.isEmpty) return null;
    if (!t.contains('://')) {
      // 局域网地址（IP、localhost、没有点的主机名、.local/.lan）一般没有证书：当 http；其它当 https
      final host = t.split('/').first.replaceAll(RegExp(r':\d+$'), '').toLowerCase();
      final lan = RegExp(r'^[\d.]+$').hasMatch(host) || host.startsWith('[') || !host.contains('.') ||
          RegExp(r'\.(local|lan|home|internal)$').hasMatch(host);
      t = '${lan ? 'http' : 'https'}://$t';
    }
    final u = Uri.tryParse(t);
    if (u == null || (u.scheme != 'http' && u.scheme != 'https') || u.host.isEmpty) return null;
    final path = u.path.replaceAll(RegExp(r'/+$'), '');
    return '${u.scheme}://${u.host}${u.hasPort ? ':${u.port}' : ''}$path';
  }

  /// 从粘贴的文字 / 扫到的链接里解析；不像邀请就返回 null
  static Invite? parse(String? raw) {
    final s = (raw ?? '').trim();
    if (s.isEmpty) return null;
    final u = Uri.tryParse(s);
    if (u != null && (u.scheme == 'http' || u.scheme == 'https' || u.scheme == 'hazel') && (u.hasFragment || u.hasQuery)) {
      final q = {...u.queryParameters, ..._params(u.fragment)};
      final c = normCode(q['c'] ?? '');
      if (c.length != 12) return null;
      return Invite(c, normServer(q['s']));
    }
    final c = normCode(s);
    return c.length == 12 && !s.contains('/') ? Invite(c) : null;
  }

  static Map<String, String> _params(String frag) {
    try {
      return Uri.splitQueryString(frag);
    } catch (_) {
      return const {};
    }
  }
}

/// 服务器地址显示用：只要主机名（带非默认端口）
String serverLabel(String server) {
  final u = Uri.tryParse(server);
  if (u == null || u.host.isEmpty) return server;
  return u.hasPort ? '${u.host}:${u.port}' : u.host;
}

/// 这个版本默认连的服务器（商店版留空，必须由用户填）
String get builtinServer => defaultServer;
