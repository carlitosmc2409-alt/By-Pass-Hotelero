import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pms_owner_panel/core/owner_api.dart';
import 'package:pms_owner_panel/core/owner_theme.dart';
import 'package:pms_owner_panel/main.dart';
import 'package:pms_owner_panel/screens/owner_dashboard_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const accessKey = 'staypass_owner_access_token';
  const refreshKey = 'staypass_owner_refresh_token';
  const roleKey = 'staypass_panel_role';
  const hotelIdKey = 'staypass_cleaning_hotel_id';
  const hotelNameKey = 'staypass_cleaning_hotel_name';
  const staffNameKey = 'staypass_cleaning_staff_name';
  const customUrlKey = 'staypass_owner_custom_api_url';

  late String originalBaseUrl;

  setUp(() {
    originalBaseUrl = OwnerApiClient.baseUrl;
  });

  tearDown(() {
    OwnerApiClient.baseUrl = originalBaseUrl;
  });

  group('OwnerApiClient session lifecycle', () {
    test('restores session from secure storage and clears state on logout',
        () async {
      final secureBacking = <String, String>{
        accessKey: 'owner-access-jwt',
        refreshKey: 'owner-refresh-jwt',
      };
      FlutterSecureStorage.setMockInitialValues(secureBacking);
      SharedPreferences.setMockInitialValues({
        roleKey: 'CLEANING',
        hotelIdKey: 'hotel-1',
        hotelNameKey: 'Hotel Test',
        staffNameKey: 'camarera1',
        customUrlKey: 'https://panel.example.com/api/v1',
      });

      final api = OwnerApiClient();
      final restored = await api.restoreSession();

      expect(restored, isTrue);
      expect(api.hasToken, isTrue);
      expect(api.role, 'CLEANING');
      expect(api.isCleaningRole, isTrue);
      expect(api.cleaningHotelId, 'hotel-1');
      expect(api.cleaningHotelName, 'Hotel Test');
      expect(api.staffName, 'camarera1');
      expect(OwnerApiClient.baseUrl, 'https://panel.example.com/api/v1');

      await api.logout();
      final prefs = await SharedPreferences.getInstance();

      expect(api.hasToken, isFalse);
      expect(api.role, 'OWNER');
      expect(api.cleaningHotelId, isNull);
      expect(api.cleaningHotelName, isNull);
      expect(api.staffName, isNull);
      expect(secureBacking.containsKey(accessKey), isFalse);
      expect(secureBacking.containsKey(refreshKey), isFalse);
      expect(prefs.containsKey(roleKey), isFalse);
      expect(prefs.containsKey(hotelIdKey), isFalse);
      expect(prefs.containsKey(hotelNameKey), isFalse);
      expect(prefs.containsKey(staffNameKey), isFalse);
    });

    test('migrates legacy SharedPreferences tokens into secure storage',
        () async {
      final secureBacking = <String, String>{};
      FlutterSecureStorage.setMockInitialValues(secureBacking);
      SharedPreferences.setMockInitialValues({
        accessKey: 'legacy-access',
        refreshKey: 'legacy-refresh',
        roleKey: 'OWNER',
      });

      final api = OwnerApiClient();
      final restored = await api.restoreSession();
      final prefs = await SharedPreferences.getInstance();

      expect(restored, isTrue);
      expect(secureBacking[accessKey], 'legacy-access');
      expect(secureBacking[refreshKey], 'legacy-refresh');
      expect(prefs.containsKey(accessKey), isFalse);
      expect(prefs.containsKey(refreshKey), isFalse);
    });
  });

  testWidgets(
    'OwnerPanelApp shows receptionist mobile redirect instead of OwnerDashboardScreen',
    (WidgetTester tester) async {
      final secureBacking = <String, String>{
        accessKey: 'receptionist-token',
      };
      FlutterSecureStorage.setMockInitialValues(secureBacking);
      SharedPreferences.setMockInitialValues({
        roleKey: 'RECEPTIONIST',
      });

      await OwnerTheme.loadSavedTheme();
      await tester.pumpWidget(const OwnerPanelApp());
      await tester.pumpAndSettle();

      expect(
        find.text(
          'El panel de Recepción está disponible en la app StayPass Móvil.',
        ),
        findsOneWidget,
      );
      expect(find.byIcon(Icons.support_agent_rounded), findsOneWidget);
      expect(find.text('Cerrar sesión'), findsOneWidget);
      expect(find.byType(OwnerDashboardScreen), findsNothing);

      // Logout clears the session and returns to login screen.
      await tester.tap(find.text('Cerrar sesión'));
      await tester.pumpAndSettle();

      expect(find.text('StayPass · Panel del Propietario'), findsOneWidget);
      expect(secureBacking.containsKey(accessKey), isFalse);
    },
  );
}
