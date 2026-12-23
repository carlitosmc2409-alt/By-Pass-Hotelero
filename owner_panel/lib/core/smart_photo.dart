import 'dart:collection';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import 'owner_theme.dart';

/// Renderiza una fotografía del hotel o suite admitiendo tanto URLs HTTP/HTTPS
/// como imágenes locales subidas por el propietario en `data:image/...;base64,...`.
class SmartPhoto extends StatelessWidget {
  static const int _maxCacheEntries = 24;
  static final LinkedHashMap<String, Uint8List> _decodedCache =
      LinkedHashMap<String, Uint8List>();

  final String? source;
  final double? width;
  final double? height;
  final int? cacheWidth;
  final int? cacheHeight;
  final BoxFit fit;
  final BorderRadius? borderRadius;
  final Widget? fallback;

  const SmartPhoto({
    super.key,
    required this.source,
    this.width,
    this.height,
    this.cacheWidth,
    this.cacheHeight,
    this.fit = BoxFit.cover,
    this.borderRadius,
    this.fallback,
  });

  static Uint8List? _decodeDataUri(String src) {
    final cached = _decodedCache.remove(src);
    if (cached != null) {
      // Re-insert at the tail to mark as most recently used.
      _decodedCache[src] = cached;
      return cached;
    }

    final commaIdx = src.indexOf('base64,');
    if (commaIdx == -1) return null;

    final payload =
        src.substring(commaIdx + 7).replaceAll(RegExp(r'\s+'), '');
    if (payload.isEmpty) return null;

    try {
      final bytes = base64Decode(payload);
      if (bytes.isEmpty) return null;
      if (_decodedCache.length >= _maxCacheEntries) {
        _decodedCache.remove(_decodedCache.keys.first);
      }
      _decodedCache[src] = bytes;
      return bytes;
    } on FormatException {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final src = source?.trim() ?? '';
    Widget content;

    if (src.isEmpty) {
      content = _buildFallback();
    } else if (src.toLowerCase().startsWith('data:image')) {
      final bytes = _decodeDataUri(src);
      if (bytes != null) {
        content = Image.memory(
          bytes,
          width: width,
          height: height,
          cacheWidth: cacheWidth,
          cacheHeight: cacheHeight,
          fit: fit,
          errorBuilder: (_, __, ___) => _buildFallback(),
        );
      } else {
        content = _buildFallback();
      }
    } else {
      content = Image.network(
        src,
        width: width,
        height: height,
        cacheWidth: cacheWidth,
        cacheHeight: cacheHeight,
        fit: fit,
        errorBuilder: (_, __, ___) => _buildFallback(),
      );
    }

    if (borderRadius != null) {
      return ClipRRect(
        borderRadius: borderRadius!,
        child: content,
      );
    }
    return content;
  }

  Widget _buildFallback() {
    if (fallback != null) return fallback!;
    return Container(
      width: width,
      height: height,
      color: OwnerTheme.surface,
      child: Center(
        child: Icon(
          Icons.add_a_photo_outlined,
          color: OwnerTheme.textSecondary,
          size: 26,
        ),
      ),
    );
  }
}
