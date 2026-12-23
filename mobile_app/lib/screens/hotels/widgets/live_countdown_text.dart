import 'dart:async';

import 'package:flutter/material.dart';

/// Tiny leaf widget that ticks every second without rebuilding its parent.
class LiveCountdownText extends StatefulWidget {
  const LiveCountdownText({
    super.key,
    required this.targetTime,
    this.style,
    this.prefix = '',
    this.expiredText = '00:00',
    this.onExpired,
  });

  final DateTime targetTime;
  final TextStyle? style;
  final String prefix;
  final String expiredText;
  final VoidCallback? onExpired;

  @override
  State<LiveCountdownText> createState() => _LiveCountdownTextState();
}

class _LiveCountdownTextState extends State<LiveCountdownText> {
  Timer? _timer;
  late Duration _remaining;
  bool _expiredNotified = false;

  @override
  void initState() {
    super.initState();
    _remaining = _computeRemaining();
    if (_remaining == Duration.zero) {
      _expiredNotified = true;
      if (widget.onExpired != null) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) {
            widget.onExpired?.call();
          }
        });
      }
    } else {
      _startTimer();
    }
  }

  @override
  void didUpdateWidget(covariant LiveCountdownText oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.targetTime != widget.targetTime) {
      _timer?.cancel();
      _timer = null;
      _expiredNotified = false;
      _remaining = _computeRemaining();
      if (_remaining == Duration.zero) {
        _expiredNotified = true;
        if (widget.onExpired != null) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) {
              widget.onExpired?.call();
            }
          });
        }
      } else {
        _startTimer();
      }
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _timer = null;
    super.dispose();
  }

  Duration _computeRemaining() {
    final diff = widget.targetTime.difference(DateTime.now());
    return diff.isNegative ? Duration.zero : diff;
  }

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      final next = _computeRemaining();
      setState(() {
        _remaining = next;
      });
      if (next == Duration.zero) {
        _timer?.cancel();
        _timer = null;
        if (!_expiredNotified) {
          _expiredNotified = true;
          widget.onExpired?.call();
        }
      }
    });
  }

  String _formatDuration(Duration d) {
    final hours = d.inHours;
    final minutes = d.inMinutes.remainder(60).toString().padLeft(2, '0');
    final seconds = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    if (hours > 0) {
      return '${hours.toString().padLeft(2, '0')}:$minutes:$seconds';
    }
    return '$minutes:$seconds';
  }

  @override
  Widget build(BuildContext context) {
    final baseStyle = widget.style ?? DefaultTextStyle.of(context).style;
    final effectiveStyle = baseStyle.copyWith(
      fontFeatures: <FontFeature>[
        ...?baseStyle.fontFeatures,
        const FontFeature.tabularFigures(),
      ],
    );

    final text = _remaining == Duration.zero
        ? widget.expiredText
        : '${widget.prefix}${_formatDuration(_remaining)}';

    return Text(text, style: effectiveStyle);
  }
}
