// HGhubX Flutter 原型：连接码登录 + 竖滑信息流 + 原生播放器（安卓 ExoPlayer / iOS AVPlayer）。
// 只验证「原生播放器 + 原生界面」在真机上的流畅度、跳转速度、发热，不追求功能齐全。
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:video_player/video_player.dart';

import 'update.dart';

const defaultServer = String.fromEnvironment('HG_SERVER', defaultValue: 'https://media.infer.ing');

/* ───────────── 接口 ───────────── */

class Api {
  Api(this.server, [this.token]);
  final String server;
  String? token;

  /// 服务器只有一个入口：把 method + path + body 装进信封 POST 到 /api/edge/request
  Future<dynamic> edge(String method, String path, {Object? body}) async {
    final env = {
      'method': method,
      'path': path,
      'body': body == null ? '' : base64.encode(utf8.encode(jsonEncode(body))),
      'content_type': body == null ? '' : 'application/json',
    };
    final res = await http
        .post(Uri.parse('$server/api/edge/request'),
            headers: {
              'Content-Type': 'application/json',
              if (token != null) 'Authorization': 'Bearer $token',
            },
            body: jsonEncode(env))
        .timeout(const Duration(seconds: 20));
    if (res.statusCode == 401) throw ApiError('连接已失效，请重新输入连接码', auth: true);
    final j = jsonDecode(utf8.decode(res.bodyBytes));
    if (j is! Map || j['status'] != 1) throw ApiError('${j is Map ? j['msg'] : '服务器返回异常'}');
    return j['data'];
  }

  Future<String> login(String code) async {
    final d = await edge('POST', '/api/account/loginByPassword', body: {'username': 'flutter', 'password': code.trim()});
    return token = d['token'] as String;
  }

  Future<List<Film>> page(int n) async {
    final d = await edge('GET', '/api/videos?page=$n&size=20');
    return [for (final it in d['items'] as List) Film.fromJson(it as Map)];
  }

  Future<String> playUrl(int id) async {
    final d = await edge('GET', '/api/videos/$id/play?ep=1');
    return d['video_url'] as String;
  }
}

class ApiError implements Exception {
  ApiError(this.msg, {this.auth = false});
  final String msg;
  final bool auth;
  @override
  String toString() => msg;
}

class Film {
  Film(this.id, this.title, this.cover, this.duration, this.category);
  final int id;
  final String title, cover, duration, category;
  factory Film.fromJson(Map j) => Film(j['id'] as int, '${j['title'] ?? ''}', '${j['cover'] ?? ''}',
      '${j['duration'] ?? ''}', '${(j['author'] as Map?)?['name'] ?? ''}');
}

/* ───────────── 入口 ───────────── */

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(SystemUiOverlayStyle.light);
  runApp(const App());
}

class App extends StatelessWidget {
  const App({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'HGhubX',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(brightness: Brightness.dark, colorSchemeSeed: const Color(0xFF0B6E99), useMaterial3: true),
        home: const Gate(),
      );
}

class Gate extends StatefulWidget {
  const Gate({super.key});
  @override
  State<Gate> createState() => _GateState();
}

class _GateState extends State<Gate> {
  Api? api;
  bool loading = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => Updater.check(context));
    SharedPreferences.getInstance().then((p) {
      final t = p.getString('token');
      setState(() {
        if (t != null) api = Api(defaultServer, t);
        loading = false;
      });
    });
  }

  Future<void> signedIn(Api a) async {
    (await SharedPreferences.getInstance()).setString('token', a.token!);
    setState(() => api = a);
  }

  Future<void> signOut() async {
    (await SharedPreferences.getInstance()).remove('token');
    setState(() => api = null);
  }

  @override
  Widget build(BuildContext context) {
    if (loading) return const Scaffold(backgroundColor: Colors.black);
    final a = api;
    return a == null ? LoginPage(onDone: signedIn) : FeedPage(api: a, onAuthLost: signOut);
  }
}

/* ───────────── 连接码 ───────────── */

class LoginPage extends StatefulWidget {
  const LoginPage({super.key, required this.onDone});
  final void Function(Api) onDone;
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final ctl = TextEditingController();
  String? err;
  bool busy = false;

  Future<void> submit() async {
    if (ctl.text.trim().isEmpty || busy) return;
    setState(() { busy = true; err = null; });
    final a = Api(defaultServer);
    try {
      await a.login(ctl.text);
      widget.onDone(a);
    } catch (e) {
      setState(() => err = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const Text('HGhubX', style: TextStyle(fontSize: 32, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              const Text('Flutter 原型 · 输入设备连接码', style: TextStyle(color: Colors.white70)),
              const SizedBox(height: 24),
              TextField(
                key: const Key('code'),
                controller: ctl,
                autofocus: true,
                textInputAction: TextInputAction.go,
                onSubmitted: (_) => submit(),
                decoration: InputDecoration(border: const OutlineInputBorder(), labelText: '连接码', errorText: err),
              ),
              const SizedBox(height: 16),
              FilledButton(onPressed: busy ? null : submit, child: Text(busy ? '连接中…' : '连接')),
            ]),
          ),
        ),
      );
}

/* ───────────── 信息流 ───────────── */

class FeedPage extends StatefulWidget {
  const FeedPage({super.key, required this.api, required this.onAuthLost});
  final Api api;
  final VoidCallback onAuthLost;
  @override
  State<FeedPage> createState() => _FeedPageState();
}

class _FeedPageState extends State<FeedPage> {
  final films = <Film>[];
  int nextPage = 1;
  bool loadingMore = false, end = false;
  String? err;
  int active = 0;
  final pages = PageController();

  /// 播放器池：只给「当前」和「下一部」建播放器，其他一律释放，控制内存和发热
  final players = <int, Slot>{};

  @override
  void initState() {
    super.initState();
    more();
  }

  @override
  void dispose() {
    for (final s in players.values) {
      s.dispose();
    }
    pages.dispose();
    super.dispose();
  }

  Future<void> more() async {
    if (loadingMore || end) return;
    loadingMore = true;
    try {
      final got = await widget.api.page(nextPage);
      nextPage++;
      setState(() {
        films.addAll(got);
        end = got.isEmpty;
        err = null;
      });
      syncPlayers();
    } on ApiError catch (e) {
      if (e.auth) return widget.onAuthLost();
      setState(() => err = e.msg);
    } catch (e) {
      setState(() => err = '网络错误：$e');
    } finally {
      loadingMore = false;
    }
  }

  void onPage(int i) {
    setState(() => active = i);
    if (i >= films.length - 4) more();
    syncPlayers();
  }

  void syncPlayers() {
    if (films.isEmpty) return;
    final keep = {active, if (active + 1 < films.length) active + 1};
    final gone = <Slot>[];
    setState(() {
      for (final i in players.keys.toList()) {
        if (!keep.contains(i)) gone.add(players.remove(i)!);
      }
      for (final i in keep) {
        players.putIfAbsent(i, () => Slot(widget.api, films[i]));
      }
    });
    for (final s in gone) {
      s.pause();
    }
    // 等这一帧画完、界面不再引用它们了再释放
    WidgetsBinding.instance.addPostFrameCallback((_) {
      for (final s in gone) {
        s.dispose();
      }
    });
    for (final e in players.entries) {
      e.value.setActive(e.key == active);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (films.isEmpty) {
      return Scaffold(
        backgroundColor: Colors.black,
        body: Center(
          child: err == null
              ? const CircularProgressIndicator()
              : Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(err!, textAlign: TextAlign.center),
                  TextButton(onPressed: more, child: const Text('重试')),
                ]),
        ),
      );
    }
    return Scaffold(
      backgroundColor: Colors.black,
      body: PageView.builder(
        controller: pages,
        scrollDirection: Axis.vertical,
        itemCount: films.length,
        onPageChanged: onPage,
        itemBuilder: (_, i) => FilmView(film: films[i], slot: players[i], active: i == active),
      ),
    );
  }
}

/// 一部片的播放器：拿播放地址 → 建原生播放器 → 初始化。被划走就释放。
class Slot {
  Slot(this.api, this.film) {
    _start();
  }
  final Api api;
  final Film film;
  VideoPlayerController? ctl;
  final ready = ValueNotifier<bool>(false);
  final error = ValueNotifier<String?>(null);
  bool _active = false, _disposed = false;

  Future<void> _start() async {
    try {
      final url = await api.playUrl(film.id);
      if (_disposed) return;
      final c = VideoPlayerController.networkUrl(
        Uri.parse(url),
        formatHint: url.contains('.m3u8') ? VideoFormat.hls : null,
        videoPlayerOptions: VideoPlayerOptions(mixWithOthers: false),
      );
      ctl = c;
      await c.initialize();
      if (_disposed) return;
      await c.setLooping(true);
      ready.value = true;
      if (_active) c.play();
    } catch (e) {
      if (!_disposed) error.value = '播放失败：$e';
    }
  }

  void setActive(bool on) {
    _active = on;
    final c = ctl;
    if (c == null || !ready.value) return;
    on ? c.play() : c.pause();
  }

  void pause() {
    _active = false;
    ctl?.pause();
  }

  void dispose() {
    _disposed = true;
    ctl?.dispose();
    ready.dispose();
    error.dispose();
  }
}

class FilmView extends StatelessWidget {
  const FilmView({super.key, required this.film, required this.slot, required this.active});
  final Film film;
  final Slot? slot;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final s = slot;
    return Stack(fit: StackFit.expand, children: [
      // 封面垫底，播放器就绪后盖在上面；每一屏用自己的封面，不会残留上一部的画面
      if (film.cover.isNotEmpty)
        Image.network(film.cover, fit: BoxFit.cover, gaplessPlayback: false, errorBuilder: (_, __, ___) => const SizedBox()),
      if (s != null)
        ValueListenableBuilder<bool>(
          valueListenable: s.ready,
          builder: (_, ok, __) => ok && s.ctl != null
              ? ColoredBox(
                  color: Colors.black,
                  child: Center(child: AspectRatio(aspectRatio: s.ctl!.value.aspectRatio, child: VideoPlayer(s.ctl!))),
                )
              : const SizedBox(),
        ),
      if (s != null && active) Controls(slot: s, film: film) else _Title(film: film),
    ]);
  }
}

class _Title extends StatelessWidget {
  const _Title({required this.film});
  final Film film;
  @override
  Widget build(BuildContext context) => Positioned(
        left: 16,
        right: 16,
        bottom: 48,
        child: Text(film.title, maxLines: 2, overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600, shadows: [Shadow(blurRadius: 6)])),
      );
}

/* ───────────── 手势与进度条（只在当前这一屏存在） ───────────── */

class Controls extends StatefulWidget {
  const Controls({super.key, required this.slot, required this.film});
  final Slot slot;
  final Film film;
  @override
  State<Controls> createState() => _ControlsState();
}

class _ControlsState extends State<Controls> {
  static const seekStep = Duration(seconds: 10);
  String? flash; // 「+10s」「已暂停」之类的短提示
  Timer? flashTimer;
  double? dragFrac; // 拖进度条时的预览位置
  double hdx = 0;

  VideoPlayerController? get c => widget.slot.ctl;

  void show(String text) {
    flashTimer?.cancel();
    setState(() => flash = text);
    flashTimer = Timer(const Duration(milliseconds: 700), () => mounted ? setState(() => flash = null) : null);
  }

  Future<void> seekBy(Duration d) async {
    final ctl = c;
    if (ctl == null || !ctl.value.isInitialized) return;
    var to = ctl.value.position + d;
    if (to < Duration.zero) to = Duration.zero;
    if (to > ctl.value.duration) to = ctl.value.duration;
    show(d.isNegative ? '« ${d.inSeconds.abs()}s' : '${d.inSeconds}s »');
    await ctl.seekTo(to);
  }

  void togglePause() {
    final ctl = c;
    if (ctl == null || !ctl.value.isInitialized) return;
    if (ctl.value.isPlaying) {
      ctl.pause();
      show('已暂停');
    } else {
      ctl.play();
    }
  }

  @override
  void dispose() {
    flashTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final w = MediaQuery.sizeOf(context).width;
    return Stack(fit: StackFit.expand, children: [
      GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: togglePause,
        onDoubleTapDown: (d) => seekBy(d.localPosition.dx > w / 2 ? seekStep : -seekStep),
        onDoubleTap: () {},
        // 横滑：往右快进、往左快退（与现在的安卓版一致）
        onHorizontalDragStart: (_) => hdx = 0,
        onHorizontalDragUpdate: (d) => hdx += d.delta.dx,
        onHorizontalDragEnd: (_) {
          if (hdx.abs() > 40) seekBy(hdx > 0 ? seekStep : -seekStep);
        },
      ),
      ValueListenableBuilder<String?>(
        valueListenable: widget.slot.error,
        builder: (_, e, __) => e == null
            ? ValueListenableBuilder<bool>(
                valueListenable: widget.slot.ready,
                builder: (_, ok, __) => ok ? const SizedBox() : const Center(child: CircularProgressIndicator()),
              )
            : Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(e, textAlign: TextAlign.center))),
      ),
      if (flash != null)
        Center(
          child: DecoratedBox(
            decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(12)),
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10), child: Text(flash!, style: const TextStyle(fontSize: 20))),
          ),
        ),
      Positioned(
        left: 0,
        right: 0,
        bottom: 0,
        child: SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Text(widget.film.title, maxLines: 2, overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600, shadows: [Shadow(blurRadius: 6)])),
              if (widget.film.category.isNotEmpty)
                Text(widget.film.category, style: const TextStyle(color: Colors.white70, fontSize: 13)),
              const SizedBox(height: 6),
              ValueListenableBuilder<bool>(
                valueListenable: widget.slot.ready,
                builder: (_, ok, __) => ok && c != null ? _bar(c!) : const SizedBox(height: 28),
              ),
            ]),
          ),
        ),
      ),
    ]);
  }

  Widget _bar(VideoPlayerController ctl) => ValueListenableBuilder<VideoPlayerValue>(
        valueListenable: ctl,
        builder: (_, v, __) {
          final total = v.duration.inMilliseconds;
          final frac = dragFrac ?? (total > 0 ? v.position.inMilliseconds / total : 0.0);
          final buffered = total > 0 && v.buffered.isNotEmpty ? v.buffered.last.end.inMilliseconds / total : 0.0;
          return Row(children: [
            Text(fmt(Duration(milliseconds: (frac * total).round())), style: const TextStyle(fontSize: 12)),
            Expanded(
              child: SliderTheme(
                data: SliderTheme.of(context).copyWith(trackHeight: 3, thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6)),
                child: Slider(
                  value: frac.clamp(0.0, 1.0),
                  secondaryTrackValue: buffered.clamp(0.0, 1.0),
                  onChanged: (x) => setState(() => dragFrac = x),
                  onChangeEnd: (x) async {
                    await ctl.seekTo(Duration(milliseconds: (x * total).round()));
                    if (mounted) setState(() => dragFrac = null);
                  },
                ),
              ),
            ),
            Text(fmt(v.duration), style: const TextStyle(fontSize: 12)),
            // 位置始终留着，缓冲转圈出现/消失时进度条不跟着伸缩
            Padding(
              padding: const EdgeInsets.only(left: 6),
              child: SizedBox(width: 12, height: 12, child: v.isBuffering ? const CircularProgressIndicator(strokeWidth: 2) : null),
            ),
          ]);
        },
      );
}

String fmt(Duration d) {
  final s = d.inSeconds;
  final h = s ~/ 3600, m = (s % 3600) ~/ 60, sec = s % 60;
  String two(int n) => n.toString().padLeft(2, '0');
  return h > 0 ? '$h:${two(m)}:${two(sec)}' : '${two(m)}:${two(sec)}';
}
