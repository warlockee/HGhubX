// 榛子 Hazel 标志：和 brand/mark.svg 同一套路径（200×200 坐标），用 Canvas 画，不引 SVG 库。
import 'package:flutter/material.dart';

import 'brand.dart';

class HazelMark extends StatelessWidget {
  const HazelMark({super.key, this.size = 64, this.body = Brand.shell, this.cap = Brand.kernel, this.play = Brand.night});
  final double size;
  final Color body, cap, play;

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'Hazel',
        image: true,
        child: CustomPaint(size: Size.square(size), painter: _MarkPainter(body, cap, play)),
      );
}

class _MarkPainter extends CustomPainter {
  _MarkPainter(this.body, this.cap, this.play);
  final Color body, cap, play;

  @override
  void paint(Canvas c, Size s) {
    c.scale(s.width / 200);
    final fruit = Path()
      ..moveTo(100, 44)
      ..cubicTo(136, 44, 158, 78, 158, 114)
      ..cubicTo(158, 150, 132, 176, 100, 176)
      ..cubicTo(68, 176, 42, 150, 42, 114)
      ..cubicTo(42, 78, 64, 44, 100, 44)
      ..close();
    final hat = Path()
      ..moveTo(46, 82)
      ..cubicTo(54, 52, 76, 34, 100, 34)
      ..cubicTo(124, 34, 146, 52, 154, 82)
      ..cubicTo(140, 74, 126, 79, 118, 70)
      ..cubicTo(112, 78, 88, 78, 82, 70)
      ..cubicTo(74, 79, 60, 74, 46, 82)
      ..close();
    final tri = Path()
      ..moveTo(88, 102)
      ..lineTo(124, 123)
      ..lineTo(88, 144)
      ..close();
    c.drawPath(fruit, Paint()..color = body);
    c.drawPath(hat, Paint()..color = cap);
    c.drawLine(const Offset(100, 34), const Offset(105, 16), Paint()
      ..color = cap
      ..strokeWidth = 7
      ..strokeCap = StrokeCap.round);
    c.drawPath(tri, Paint()..color = play);
  }

  @override
  bool shouldRepaint(_MarkPainter o) => o.body != body || o.cap != cap || o.play != play;
}

/// 标志 + 字标「Hazel / 榛子」
class HazelLockup extends StatelessWidget {
  const HazelLockup({super.key, this.size = 56});
  final double size;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Row(mainAxisSize: MainAxisSize.min, children: [
      HazelMark(size: size, play: cs.surface),
      SizedBox(width: size * 0.12),
      Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Text('Hazel', style: TextStyle(fontSize: size * 0.62, height: 1.05, fontWeight: FontWeight.w700, letterSpacing: -0.5, color: cs.onSurface)),
        Text('榛子', style: TextStyle(fontSize: size * 0.28, height: 1.2, fontWeight: FontWeight.w600, letterSpacing: 3, color: cs.secondary)),
      ]),
    ]);
  }
}
