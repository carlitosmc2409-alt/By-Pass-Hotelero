import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Minimal wrapper around [FlutterSecureStorage] for auth tokens.
///
/// Android uses the plugin v10/v11 default ciphers
/// (RSA/ECB/OAEPWithSHA-256AndMGF1Padding key wrap + AES/GCM/NoPadding storage);
/// the legacy `encryptedSharedPreferences` flag is deprecated in v10 and
/// removed in v11.
/// iOS restricts Keychain items to `first_unlock_this_device`.
class SecureStore {
  const SecureStore._();

  static const FlutterSecureStorage _storage = FlutterSecureStorage(
    aOptions: AndroidOptions(),
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );

  static Future<String?> read(String key) async {
    try {
      return await _storage.read(key: key);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    } on UnsupportedError {
      return null;
    }
  }

  /// Writes [value] for [key]. Returns `true` if persisted, or `false` if the
  /// platform plugin is unavailable (e.g. widget tests) or reports an error.
  static Future<bool> write(String key, String value) async {
    try {
      await _storage.write(key: key, value: value);
      return true;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    } on UnsupportedError {
      return false;
    }
  }

  static Future<void> delete(String key) async {
    try {
      await _storage.delete(key: key);
    } on MissingPluginException {
      // Ignore in test environments without the native plugin registered.
    } on PlatformException {
      // Avoid crashing if secure storage is temporarily unavailable.
    } on UnsupportedError {
      // Ignore on platforms without a registered implementation.
    }
  }

  static Future<Map<String, String>> readAll() async {
    try {
      return await _storage.readAll();
    } on MissingPluginException {
      return const {};
    } on PlatformException {
      return const {};
    } on UnsupportedError {
      return const {};
    }
  }
}
