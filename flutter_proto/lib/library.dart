// 「片库」页（首页左上角进入）：两个标签
// - 片库：搜索（停手 350ms 后搜）+ 分类筛选 + 无限列表；点一行直接播放，右边 ⊕ 加入待播（再点移出）
// - 队列：待播队列，点一行播放，右边 × 移出、按住 ≡ 拖动排序，清空要点两次
import 'dart:async';

import 'package:flutter/material.dart';

import 'api.dart';
import 'store.dart';
import 'ui.dart';

class LibraryPage extends StatefulWidget {
  const LibraryPage({super.key, required this.api, required this.currentId, required this.onPlay, this.initialTab = 0, this.onClose});
  final Api api;
  final int? currentId;
  final void Function(Film f) onPlay;
  final int initialTab;
  /// 桌面版：嵌在首页右侧当抽屉用（不是单独一页）；点 × 调这个
  final VoidCallback? onClose;
  @override
  State<LibraryPage> createState() => _LibraryPageState();
}

class _LibraryPageState extends State<LibraryPage> {
  final q = TextEditingController();
  Timer? debounce;
  List<({String name, int count})> cats = [];
  String? cat; // null = 全部
  final items = <Film>[];
  int page = 0, pages = 1;
  bool loading = false;
  String? err;
  int gen = 0;
  late final confirm = ConfirmTap(const Duration(seconds: 9), () => mounted ? setState(() {}) : null);
  final scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    widget.api.categories().then((c) => mounted ? setState(() => cats = c) : null, onError: (_) {});
    _reset();
    scroll.addListener(() {
      if (scroll.position.pixels > scroll.position.maxScrollExtent - 600) _load();
    });
  }

  @override
  void dispose() {
    debounce?.cancel();
    confirm.dispose();
    scroll.dispose();
    q.dispose();
    super.dispose();
  }

  void _reset() {
    gen++;
    items.clear();
    page = 0;
    pages = 1;
    err = null;
    loading = false;
    _load();
  }

  Future<void> _load() async {
    if (loading || page >= pages) return;
    loading = true;
    final g = gen;
    final text = q.text.trim();
    try {
      final p = text.isNotEmpty
          ? await widget.api.search(text, page + 1, size: 30)
          : cat != null
              ? await widget.api.category(cat!, page + 1)
              : await widget.api.videos(page + 1);
      if (g != gen || !mounted) return;
      setState(() {
        page++;
        pages = p.pages;
        items.addAll(p.items.where((f) => !items.any((x) => x.id == f.id)));
      });
    } catch (e) {
      if (g == gen && mounted) setState(() => err = '$e');
    } finally {
      if (g == gen) loading = false;
    }
  }

  void play(Film f) {
    if (widget.onClose == null) Navigator.pop(context);
    widget.onPlay(f);
  }

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      initialIndex: widget.initialTab,
      child: Scaffold(
        backgroundColor: widget.onClose == null ? null : Colors.transparent,
        appBar: AppBar(
          title: const Text('片库'),
          automaticallyImplyLeading: widget.onClose == null,
          backgroundColor: widget.onClose == null ? null : Colors.transparent,
          actions: [
            if (widget.onClose != null) IconButton(tooltip: '收起（Q）', onPressed: widget.onClose, icon: const Icon(Icons.close_rounded)),
          ],
          bottom: TabBar(tabs: [
            const Tab(text: '片库'),
            ListenableBuilder(listenable: Store.i, builder: (_, __) => Tab(text: '队列 ${Store.i.queue.isEmpty ? '' : Store.i.queue.length}')),
          ]),
        ),
        body: TabBarView(children: [_library(), _queue()]),
      ),
    );
  }

  Widget _library() => Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
          child: TextField(
            controller: q,
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              hintText: '搜索片名或分类',
              prefixIcon: const Icon(Icons.search_rounded),
              isDense: true,
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
              suffixIcon: q.text.isEmpty
                  ? null
                  : IconButton(
                      onPressed: () {
                        q.clear();
                        setState(_reset);
                      },
                      icon: const Icon(Icons.close_rounded)),
            ),
            onChanged: (_) {
              debounce?.cancel();
              debounce = Timer(const Duration(milliseconds: 350), () => setState(_reset));
            },
          ),
        ),
        if (cats.isNotEmpty)
          SizedBox(
            height: 44,
            child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 8), children: [
              for (final c in [null, ...cats])
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
                  child: ChoiceChip(
                    label: Text(c == null ? '全部' : '${c.name} ${c.count}'),
                    selected: cat == c?.name,
                    onSelected: (_) => setState(() {
                      cat = c?.name;
                      _reset();
                    }),
                  ),
                ),
            ]),
          ),
        Expanded(
          child: ListenableBuilder(
            listenable: Store.i,
            builder: (context, _) {
              if (items.isEmpty) {
                return Center(
                  child: err != null
                      ? Column(mainAxisSize: MainAxisSize.min, children: [Text(err!), TextButton(onPressed: () => setState(_reset), child: const Text('重试'))])
                      : loading || page == 0
                          ? const CircularProgressIndicator()
                          : const Text('没有找到'),
                );
              }
              return ListView.builder(
                controller: scroll,
                itemCount: items.length + 1,
                itemBuilder: (_, i) {
                  if (i == items.length) {
                    return Padding(
                      padding: const EdgeInsets.all(16),
                      child: Center(child: page < pages ? const CircularProgressIndicator() : Text('共 ${items.length} 部', style: const TextStyle(color: Colors.grey))),
                    );
                  }
                  final f = items[i];
                  final playing = f.id == widget.currentId;
                  final queued = Store.i.inQueue(f.id);
                  return _Row(
                    film: f,
                    badge: playing ? '正在播放' : null,
                    onTap: playing ? null : () => play(f),
                    trailing: playing
                        ? null
                        : IconButton(
                            tooltip: queued ? '移出待播' : '加入待播',
                            onPressed: () {
                              if (queued) {
                                Store.i.dequeue(f.id);
                                toast('已移出待播');
                              } else {
                                Store.i.enqueue(f);
                                toast('已加入待播 · 第 ${Store.i.queue.length} 部');
                              }
                            },
                            icon: Icon(queued ? Icons.playlist_add_check_rounded : Icons.add_circle_outline_rounded,
                                color: queued ? Theme.of(context).colorScheme.primary : null),
                          ),
                  );
                },
              );
            },
          ),
        ),
      ]);

  Widget _queue() => ListenableBuilder(
        listenable: Store.i,
        builder: (context, _) {
          final qs = Store.i.queue;
          if (qs.isEmpty) {
            return const Center(child: Text('待播队列是空的\n在片库里点影片右边的 ⊕ 加进来', textAlign: TextAlign.center, style: TextStyle(color: Colors.grey, height: 1.6)));
          }
          return Column(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 8, 0),
              child: Row(children: [
                Text('共 ${qs.length} 部，按顺序接着播 · 按住右边 ≡ 拖动排序', style: const TextStyle(color: Colors.grey, fontSize: 12)),
                const Spacer(),
                TextButton(
                  onPressed: () {
                    if (confirm.tap('clear')) Store.i.clearQueue();
                  },
                  child: Text(confirm.armed == 'clear' ? '再点一次清空' : '清空'),
                ),
              ]),
            ),
            Expanded(
              child: ReorderableListView.builder(
                buildDefaultDragHandles: false,
                itemCount: qs.length,
                onReorder: Store.i.moveQueue,
                itemBuilder: (_, i) {
                  final f = qs[i];
                  return _Row(
                    key: ValueKey(f.id),
                    film: f,
                    index: i + 1,
                    onTap: () => play(f),
                    trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                      IconButton(tooltip: '移出待播', onPressed: () => Store.i.dequeue(f.id), icon: const Icon(Icons.close_rounded)),
                      ReorderableDragStartListener(
                        index: i,
                        child: const Padding(padding: EdgeInsets.fromLTRB(4, 12, 12, 12), child: Icon(Icons.drag_handle_rounded)),
                      ),
                    ]),
                  );
                },
              ),
            ),
          ]);
        },
      );
}

class _Row extends StatelessWidget {
  const _Row({super.key, required this.film, this.onTap, this.trailing, this.badge, this.index});
  final Film film;
  final VoidCallback? onTap;
  final Widget? trailing;
  final String? badge;
  final int? index;
  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 6, 4, 6),
          child: Row(children: [
            if (index != null) SizedBox(width: 24, child: Text('$index', style: const TextStyle(color: Colors.grey))),
            ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: SizedBox(width: 112, height: 70, child: Stack(fit: StackFit.expand, children: [
                Cover(film.cover, width: 112),
                if (badge != null)
                  Align(alignment: Alignment.bottomCenter, child: Container(width: double.infinity, color: Colors.black54, padding: const EdgeInsets.symmetric(vertical: 2), child: Text(badge!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 11)))),
              ])),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(film.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 14)),
                if (film.meta.isNotEmpty) Text(film.meta, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.grey, fontSize: 12)),
              ]),
            ),
            if (trailing != null) trailing!,
          ]),
        ),
      );
}
