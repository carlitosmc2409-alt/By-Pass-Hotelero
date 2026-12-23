import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pms_guest_app/core/api_client.dart';
import 'package:pms_guest_app/core/secure_store.dart';
import 'package:pms_guest_app/core/smart_photo.dart';
import 'package:pms_guest_app/screens/hotels/widgets/live_countdown_text.dart';
import 'package:pms_guest_app/screens/stealth_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  // Keep SecureStore fallback test first so the default MethodChannel throws
  // MissingPluginException before FlutterSecureStorage.setMockInitialValues
  // installs an in-memory platform stub for subsequent tests.
  test('SecureStore falls back safely when platform plugin is unavailable',
      () async {
    expect(await SecureStore.read('missing_key'), isNull);
    expect(await SecureStore.write('missing_key', 'value'), isFalse);
    await SecureStore.delete('missing_key');
    expect(await SecureStore.readAll(), isEmpty);
  });

  group('LiveCountdownText', () {
    testWidgets('renders remaining time and ticks down cleanly',
        (WidgetTester tester) async {
      var expiredCount = 0;
      final target = DateTime.now().add(const Duration(seconds: 65));

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: LiveCountdownText(
              targetTime: target,
              prefix: 'Expira en ',
              expiredText: 'Expirado',
              onExpired: () => expiredCount++,
            ),
          ),
        ),
      );

      final initialText = tester.widget<Text>(find.byType(Text)).data;
      expect(initialText, isNotNull);
      expect(initialText, startsWith('Expira en 01:0'));
      expect(expiredCount, 0);

      await tester.pump(const Duration(seconds: 1));
      final tickedText = tester.widget<Text>(find.byType(Text)).data;
      expect(tickedText, startsWith('Expira en 01:0'));
      expect(expiredCount, 0);

      // Remove widget to confirm timer disposal leaves no pending timers.
      await tester.pumpWidget(const SizedBox.shrink());
    });

    testWidgets('renders expired fallback and invokes onExpired once',
        (WidgetTester tester) async {
      var expiredCount = 0;
      final past = DateTime.now().subtract(const Duration(seconds: 5));

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: LiveCountdownText(
              targetTime: past,
              prefix: 'Expira en ',
              expiredText: 'Tiempo agotado',
              onExpired: () => expiredCount++,
            ),
          ),
        ),
      );
      await tester.pump();

      expect(find.text('Tiempo agotado'), findsOneWidget);
      expect(expiredCount, 1);
    });
  });

  group('StealthCalculatorScreen', () {
    const pinKey = 'staypass_stealth_pin';

    test('migrates legacy SharedPreferences PIN into FlutterSecureStorage',
        () async {
      final secureBacking = <String, String>{};
      FlutterSecureStorage.setMockInitialValues(secureBacking);
      SharedPreferences.setMockInitialValues({pinKey: '7359'});

      final pin = await StealthCalculatorScreen.getSavedPin();
      final prefs = await SharedPreferences.getInstance();

      expect(pin, '7359');
      expect(secureBacking[pinKey], '7359');
      expect(prefs.containsKey(pinKey), isFalse);
    });

    testWidgets(
      'computes arithmetic, unlocks on saved PIN + =, and blocks long-press bypass',
      (WidgetTester tester) async {
        final secureBacking = <String, String>{pinKey: '7359'};
        FlutterSecureStorage.setMockInitialValues(secureBacking);
        SharedPreferences.setMockInitialValues({});

        var unlocked = false;
        await tester.pumpWidget(
          MaterialApp(
            home: StealthCalculatorScreen(
              onUnlock: () => unlocked = true,
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Arithmetic: 2 + 3 = 5
        await tester.tap(find.text('2'));
        await tester.pump();
        await tester.tap(find.text('+'));
        await tester.pump();
        await tester.tap(find.text('3'));
        await tester.pump();
        await tester.tap(find.text('='));
        await tester.pump();

        expect(unlocked, isFalse);
        final displayAfterAdd = find.descendant(
          of: find.byType(Container),
          matching: find.text('5'),
        );
        expect(displayAfterAdd, findsWidgets);

        // Long-press on '=' must NOT bypass authentication (with empty or wrong display).
        await tester.tap(find.text('C'));
        await tester.pump();
        await tester.longPress(find.text('='));
        await tester.pump();
        expect(unlocked, isFalse);

        for (final digit in ['1', '2', '3', '4']) {
          await tester.tap(find.text(digit));
          await tester.pump();
        }
        await tester.longPress(find.text('='));
        await tester.pump();
        expect(unlocked, isFalse);

        // Normal press on '=' with saved PIN unlocks.
        await tester.tap(find.text('C'));
        await tester.pump();
        for (final digit in ['7', '3', '5', '9']) {
          await tester.tap(find.text(digit));
          await tester.pump();
        }
        await tester.tap(find.text('='));
        await tester.pump();
        expect(unlocked, isTrue);
      },
    );
  });

  group('ApiClient.setCustomBaseUrl', () {
    late String originalBaseUrl;

    setUp(() {
      originalBaseUrl = ApiClient.baseUrl;
      SharedPreferences.setMockInitialValues({});
    });

    tearDown(() {
      ApiClient.baseUrl = originalBaseUrl;
    });

    test('normalizes trailing slashes and persists URL', () async {
      await ApiClient.setCustomBaseUrl('  https://hotel.example.com/api/v1///  ');
      final prefs = await SharedPreferences.getInstance();

      expect(ApiClient.baseUrl, 'https://hotel.example.com/api/v1');
      expect(
        prefs.getString('staypass_custom_api_url'),
        'https://hotel.example.com/api/v1',
      );
    });

    test('allows normalized http URL in debug test mode and ignores invalid URLs',
        () async {
      // Production builds enforce HTTPS via !kDebugMode; flutter test runs with kDebugMode == true.
      await ApiClient.setCustomBaseUrl('http://127.0.0.1:3000/api/v1/');
      expect(ApiClient.baseUrl, 'http://127.0.0.1:3000/api/v1');

      await ApiClient.setCustomBaseUrl('');
      expect(ApiClient.baseUrl, 'http://127.0.0.1:3000/api/v1');

      await ApiClient.setCustomBaseUrl('not-a-valid-url');
      expect(ApiClient.baseUrl, 'http://127.0.0.1:3000/api/v1');
    });
  });

  group('SmartPhoto', () {
    testWidgets('renders fallback safely for corrupted base64 data URI',
        (WidgetTester tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: SmartPhoto(
              source: 'data:image/png;base64,!!!NOT_VALID_BASE64!!!',
              width: 80,
              height: 80,
              cacheWidth: 160,
              cacheHeight: 160,
            ),
          ),
        ),
      );
      await tester.pump();

      expect(tester.takeException(), isNull);
      expect(find.byIcon(Icons.photo_outlined), findsOneWidget);
    });
  });
}
