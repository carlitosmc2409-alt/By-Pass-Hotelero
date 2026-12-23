import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pms_owner_panel/core/owner_theme.dart';
import 'package:pms_owner_panel/screens/dashboard/widgets/saas_billing_card.dart';

Widget _wrapCard(Widget child) {
  return MaterialApp(
    theme: OwnerTheme.darkTheme,
    home: Scaffold(
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: child,
      ),
    ),
  );
}

void main() {
  testWidgets(
      'muestra plan, badge TRIALING, KPIs de 30 días y dispara onExportCsv',
      (WidgetTester tester) async {
    var exported = false;

    await tester.pumpWidget(
      _wrapCard(
        SaasBillingCard(
          subscription: const {
            'status': 'TRIALING',
            'planId': 'starter',
            'monthlyAmountUsd': 39.0,
            'currentRoomsCount': 12,
            'trialEndsAt': '2027-01-06T12:00:00.000Z',
            'plan': {
              'id': 'starter',
              'name': 'Starter Sin Hardware',
            },
          },
          analytics: const {
            'revParDailyUsd': 14.5,
            'autoReconciliationPct': 87.5,
            'estimatedHoursSaved': 18.2,
            'roomServiceAttachRatePct': 22.0,
            'staysCount': 150,
            'approvedPaymentsCount': 160,
            'autoVerifiedCount': 140,
            'zeroClickCount': 120,
          },
          onExportCsv: () => exported = true,
        ),
      ),
    );
    await tester.pump();

    expect(find.text('TRIALING'), findsOneWidget);
    expect(find.textContaining('Starter Sin Hardware'), findsOneWidget);
    expect(find.textContaining('\$39.00/mes'), findsOneWidget);
    expect(find.text('RevPAR/día'), findsOneWidget);
    expect(find.text('\$14.50'), findsOneWidget);
    expect(find.text('% Zero-Click'), findsOneWidget);
    expect(find.text('87.5%'), findsOneWidget);
    expect(find.text('Horas ahorradas'), findsOneWidget);
    expect(find.text('18.2 h'), findsOneWidget);
    expect(find.text('Room Service attach %'), findsOneWidget);
    expect(find.text('22.0%'), findsOneWidget);

    final exportButton =
        find.text('Descargar / Copiar CSV Contable (30d)');
    expect(exportButton, findsOneWidget);
    await tester.tap(exportButton);
    await tester.pump();

    expect(exported, isTrue);
  });

  testWidgets('muestra badge ACTIVE y estado sin datos sin errores',
      (WidgetTester tester) async {
    await tester.pumpWidget(
      _wrapCard(
        const SaasBillingCard(
          subscription: {
            'status': 'ACTIVE',
            'planId': 'pro',
            'monthlyAmountUsd': 89.0,
            'currentRoomsCount': 24,
            'plan': {
              'id': 'pro',
              'name': 'Pro Autónoma',
            },
          },
          analytics: {
            'revParDailyUsd': 0,
            'autoReconciliationPct': 0,
            'estimatedHoursSaved': 0,
            'roomServiceAttachRatePct': 0,
            'staysCount': 0,
            'approvedPaymentsCount': 0,
            'autoVerifiedCount': 0,
            'zeroClickCount': 0,
          },
        ),
      ),
    );
    await tester.pump();

    expect(find.text('ACTIVE'), findsOneWidget);
    expect(find.textContaining('Pro Autónoma'), findsOneWidget);
    expect(find.text('\$0.00'), findsOneWidget);
    expect(find.text('0.0%'), findsNWidgets(2));
    expect(find.text('0.0 h'), findsOneWidget);
    expect(
      find.textContaining('Sin operaciones en los últimos 30 días'),
      findsOneWidget,
    );
  });

  testWidgets('muestra estado de error con botón Reintentar',
      (WidgetTester tester) async {
    var retried = false;

    await tester.pumpWidget(
      _wrapCard(
        SaasBillingCard(
          error: 'Error de red temporal',
          onRetry: () => retried = true,
        ),
      ),
    );
    await tester.pump();

    expect(find.text('Error de red temporal'), findsOneWidget);
    await tester.tap(find.text('Reintentar'));
    await tester.pump();

    expect(retried, isTrue);
  });
}
