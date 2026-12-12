import 'package:flutter_test/flutter_test.dart';
import 'package:hghubx_flutter/invite.dart';

void main() {
  test('分享链接：服务器和码都在 # 后面', () {
    final link = Invite.link('http://192.168.1.10:17680/', 'abcd-efgh-2345');
    expect(link, 'https://get.infer.ing/join#s=http%3A%2F%2F192.168.1.10%3A17680&c=ABCDEFGH2345');
    final i = Invite.parse(link)!;
    expect(i.server, 'http://192.168.1.10:17680');
    expect(i.code, 'ABCDEFGH2345');
    expect(i.formatted, 'ABCD-EFGH-2345');
  });
  test('App 链接 hghubx://connect', () {
    final i = Invite.parse('hghubx://connect?s=https%3A%2F%2Fmedia.example.com&c=ABCDEFGH2345')!;
    expect(i.server, 'https://media.example.com');
    expect(Invite.parse('hghubx://connect?c=ABCDEFGH2345')!.server, isNull);
  });
  test('只有连接码', () {
    expect(Invite.parse(' abcd-efgh-2345 ')!.code, 'ABCDEFGH2345');
    expect(Invite.parse('ABCD-EFGH'), isNull);
    expect(Invite.parse('https://example.com/page'), isNull);
  });
  test('只认 http/https 服务器', () {
    expect(Invite.parse('https://get.infer.ing/join#s=javascript%3Aalert(1)&c=ABCDEFGH2345')!.server, isNull);
    expect(Invite.parse('https://get.infer.ing/join#s=ftp%3A%2F%2Fx&c=ABCDEFGH2345')!.server, isNull);
  });
  test('手填地址补协议', () {
    expect(Invite.normServer('media.example.com'), 'https://media.example.com');
    expect(Invite.normServer('192.168.1.10:17680'), 'http://192.168.1.10:17680');
    expect(Invite.normServer('nas.local:17680/'), 'http://nas.local:17680');
    expect(Invite.normServer('nas:17680'), 'http://nas:17680');
    expect(Invite.normServer('localhost:17680'), 'http://localhost:17680');
    expect(Invite.normServer('http://nas:17680/'), 'http://nas:17680');
    expect(Invite.normServer('  '), isNull);
    expect(Invite.normServer('ftp://x'), isNull);
  });
  test('显示用的主机名', () {
    expect(serverLabel('https://media.infer.ing'), 'media.infer.ing');
    expect(serverLabel('http://192.168.1.10:17680'), '192.168.1.10:17680');
  });
}
