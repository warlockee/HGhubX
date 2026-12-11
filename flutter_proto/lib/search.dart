// 搜索页：搜索框 + 搜索历史 + 分类（点一下就搜这个分类）+ 结果网格（加载更多）。点结果进播放页，可以接着往下划所有结果。
import 'package:flutter/material.dart';

import 'api.dart';
import 'desktop/theme.dart';
import 'feed.dart';
import 'store.dart';
import 'ui.dart';

class SearchPage extends StatefulWidget {
  const SearchPage({super.key, required this.api, required this.focus});
  final Api api;
  final FocusNode focus;
  @override
  State<SearchPage> createState() => _SearchPageState();
}

/// 返回键：在结果页先回到搜索首页（和左上角的箭头一样）。处理了返回 true
bool Function()? searchBack;

class _SearchPageState extends State<SearchPage> {
  final q = TextEditingController();
  List<({String name, int count})>? cats;
  String? keyword;
  final results = <Film>[];
  int page = 0, pages = 0, gen = 0;
  bool loading = false;
  String? err;

  @override
  void initState() {
    super.initState();
    _cats();
    searchBack = () {
      if (keyword == null) return false;
      _leave();
      return true;
    };
  }

  void _leave() {
    setState(() {
      keyword = null;
      err = null;
      gen++;
      q.clear();
    });
  }

  Future<void> _cats() async {
    try {
      final c = await widget.api.categories();
      if (mounted) setState(() => cats = c);
    } catch (_) {
      if (mounted) setState(() => cats = []);
    }
  }

  @override
  void dispose() {
    searchBack = null;
    q.dispose();
    super.dispose();
  }

  void search(String text) {
    text = text.trim();
    if (text.isEmpty) return;
    q.text = text;
    widget.focus.unfocus();
    Store.i.addSearch(text);
    setState(() {
      keyword = text;
      results.clear();
      page = 0;
      pages = 1;
      err = null;
      gen++;
      loading = false;
    });
    _more();
  }

  Future<List<Film>> _more() async {
    if (loading || page >= pages || keyword == null) return const [];
    loading = true;
    final g = gen;
    try {
      final p = await widget.api.search(keyword!, page + 1);
      if (g != gen || !mounted) return const [];
      final fresh = p.items.where((f) => !results.any((x) => x.id == f.id)).toList();
      setState(() {
        page++;
        pages = p.pages;
        results.addAll(fresh);
      });
      return fresh;
    } catch (e) {
      if (g == gen && mounted) {
        setState(() => err = '$e');
        // 断网恢复后自己重试，不用用户点「重试」
        if (results.isEmpty) {
          Future.delayed(const Duration(seconds: 5), () {
            if (mounted && g == gen && err != null && keyword != null) search(keyword!);
          });
        }
      }
      return const [];
    } finally {
      if (g == gen) loading = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return Scaffold(
      body: Column(children: [
        SizedBox(height: pad.top + 8),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
          child: Row(children: [
            if (keyword != null)
              IconButton(
                onPressed: _leave,
                icon: const Icon(Icons.arrow_back_rounded),
              ),
            Expanded(
              child: TextField(
                controller: q,
                focusNode: widget.focus,
                textInputAction: TextInputAction.search,
                onSubmitted: search,
                decoration: InputDecoration(
                  hintText: '搜索片名或分类',
                  prefixIcon: const Icon(Icons.search_rounded),
                  isDense: true,
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
                ),
              ),
            ),
            TextButton(onPressed: () => search(q.text), child: const Text('搜索')),
          ]),
        ),
        Expanded(child: keyword == null ? _discover() : _results()),
      ]),
    );
  }

  Widget _discover() => ListenableBuilder(
        listenable: Store.i,
        builder: (context, _) {
          final hist = Store.i.searchHist;
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 120), children: [
            if (hist.isNotEmpty) ...[
              Row(children: [
                const Text('搜索历史', style: TextStyle(fontWeight: FontWeight.w600)),
                const Spacer(),
                TextButton(onPressed: Store.i.clearSearch, child: const Text('清空')),
              ]),
              Wrap(spacing: 8, runSpacing: 4, children: [for (final h in hist) ActionChip(label: Text(h), onPressed: () => search(h))]),
              const SizedBox(height: 16),
            ],
            const Text('分类', style: TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            if (cats == null)
              const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
            else if (cats!.isEmpty)
              TextButton(onPressed: _cats, child: const Text('分类加载失败，点这里重试'))
            else
              Wrap(spacing: 8, runSpacing: 4, children: [
                for (final c in cats!) ActionChip(label: Text('${c.name}  ${c.count}'), onPressed: () => search(c.name)),
              ]),
          ]);
        },
      );

  Widget _results() {
    if (results.isEmpty) {
      return Center(
        child: err != null
            ? Column(mainAxisSize: MainAxisSize.min, children: [Text(err!), TextButton(onPressed: () => search(keyword!), child: const Text('重试'))])
            : loading || page == 0
                ? const CircularProgressIndicator()
                : Text('没有找到「$keyword」相关的视频', style: const TextStyle(color: Colors.grey)),
      );
    }
    return NotificationListener<ScrollNotification>(
      onNotification: (n) {
        if (n.metrics.pixels > n.metrics.maxScrollExtent - 500) _more();
        return false;
      },
      child: GridView.builder(
        padding: const EdgeInsets.fromLTRB(12, 0, 12, 120),
        gridDelegate: isDesktop
            ? const SliverGridDelegateWithMaxCrossAxisExtent(maxCrossAxisExtent: 260, mainAxisSpacing: 14, crossAxisSpacing: 12, childAspectRatio: 0.98)
            : const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, mainAxisSpacing: 12, crossAxisSpacing: 10, childAspectRatio: 0.98),
        itemCount: results.length,
        itemBuilder: (_, i) => FilmTile(
          film: results[i],
          onTap: () => pushPage(PlayerPage(
            api: widget.api,
            films: results,
            index: i,
            title: '搜索：$keyword',
            loadMore: page < pages ? _more : null,
          )),
        ),
      ),
    );
  }
}
