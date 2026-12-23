import 'package:flutter/material.dart';
import '../../../core/owner_theme.dart';

class SaasBillingCard extends StatelessWidget {
  final Map<String, dynamic>? subscription;
  final Map<String, dynamic>? analytics;
  final bool loading;
  final bool exportingCsv;
  final String? error;
  final VoidCallback? onExportCsv;
  final VoidCallback? onRetry;

  const SaasBillingCard({
    super.key,
    this.subscription,
    this.analytics,
    this.loading = false,
    this.exportingCsv = false,
    this.error,
    this.onExportCsv,
    this.onRetry,
  });

  static double _toDouble(Object? value) {
    if (value is num) return value.toDouble();
    return double.tryParse('${value ?? ''}') ?? 0.0;
  }

  static int _toInt(Object? value) {
    if (value is int) return value;
    if (value is num) return value.toInt();
    return int.tryParse('${value ?? ''}') ?? 0;
  }

  static String _formatShortDate(Object? iso) {
    final raw = iso?.toString();
    if (raw == null || raw.isEmpty) return '';
    final dt = DateTime.tryParse(raw)?.toLocal();
    if (dt == null) return '';
    final dd = dt.day.toString().padLeft(2, '0');
    final mo = dt.month.toString().padLeft(2, '0');
    final yyyy = dt.year.toString();
    return '$dd/$mo/$yyyy';
  }

  Color _statusColor(String status) {
    switch (status.toUpperCase()) {
      case 'ACTIVE':
        return OwnerTheme.available;
      case 'TRIALING':
        return OwnerTheme.cyan;
      case 'PAST_DUE':
        return OwnerTheme.cleaning;
      case 'CANCELLED':
      case 'CANCELED':
        return OwnerTheme.occupied;
      default:
        return OwnerTheme.textSecondary;
    }
  }

  @override
  Widget build(BuildContext context) {
    final sub = subscription;
    final plan = sub?['plan'] as Map<String, dynamic>?;
    final planName = (plan?['name'] ?? sub?['planId'] ?? 'Starter Sin Hardware')
        .toString();
    final status = (sub?['status'] ?? 'TRIALING').toString().toUpperCase();
    final statusColor = _statusColor(status);
    final monthlyAmountUsd = _toDouble(sub?['monthlyAmountUsd']);
    final currentRoomsCount = _toInt(sub?['currentRoomsCount']);
    final trialEndsLabel =
        status == 'TRIALING' ? _formatShortDate(sub?['trialEndsAt']) : '';

    final kpis = analytics;
    final revParDailyUsd = _toDouble(kpis?['revParDailyUsd']);
    final autoReconciliationPct = _toDouble(kpis?['autoReconciliationPct']);
    final estimatedHoursSaved = _toDouble(kpis?['estimatedHoursSaved']);
    final roomServiceAttachRatePct =
        _toDouble(kpis?['roomServiceAttachRatePct']);
    final staysCount = _toInt(kpis?['staysCount']);
    final approvedPaymentsCount = _toInt(kpis?['approvedPaymentsCount']);
    final autoVerifiedCount = _toInt(kpis?['autoVerifiedCount']);
    final zeroClickCount = _toInt(kpis?['zeroClickCount']);
    final hasZeroData =
        kpis != null && staysCount == 0 && approvedPaymentsCount == 0;

    return Card(
      margin: const EdgeInsets.only(bottom: 18),
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(
                  Icons.workspace_premium_outlined,
                  color: OwnerTheme.gold,
                  size: 22,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Plan SaaS & Analítica ROI (30 días)',
                        style: TextStyle(
                          fontSize: 16.5,
                          fontWeight: FontWeight.w800,
                          color: OwnerTheme.textPrimary,
                        ),
                      ),
                      if (sub != null)
                        Text(
                          '$planName · \$${monthlyAmountUsd.toStringAsFixed(2)}/mes'
                          '${currentRoomsCount > 0 ? ' · $currentRoomsCount habs' : ''}'
                          '${trialEndsLabel.isNotEmpty ? ' · Prueba hasta $trialEndsLabel' : ''}',
                          style: TextStyle(
                            fontSize: 12.5,
                            color: OwnerTheme.textSecondary,
                          ),
                        ),
                    ],
                  ),
                ),
                if (sub != null)
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: statusColor.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(
                        color: statusColor.withValues(alpha: 0.4),
                      ),
                    ),
                    child: Text(
                      status,
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.4,
                        color: statusColor,
                      ),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 14),
            if (loading && sub == null && kpis == null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16),
                child: Column(
                  children: [
                    const LinearProgressIndicator(),
                    const SizedBox(height: 10),
                    Text(
                      'Cargando plan y métricas ROI...',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: OwnerTheme.textSecondary,
                      ),
                    ),
                  ],
                ),
              )
            else if (error != null && sub == null && kpis == null)
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: OwnerTheme.occupied.withValues(alpha: 0.10),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: OwnerTheme.occupied.withValues(alpha: 0.35),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      Icons.error_outline_rounded,
                      color: OwnerTheme.occupied,
                      size: 20,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        error!,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: OwnerTheme.textPrimary,
                        ),
                      ),
                    ),
                    if (onRetry != null)
                      TextButton(
                        onPressed: onRetry,
                        child: const Text('Reintentar'),
                      ),
                  ],
                ),
              )
            else ...[
              if (loading) ...[
                const LinearProgressIndicator(minHeight: 2),
                const SizedBox(height: 10),
              ],
              LayoutBuilder(
                builder: (context, constraints) {
                  final wide = constraints.maxWidth >= 560;
                  final tileWidth = wide
                      ? (constraints.maxWidth - 30) / 4
                      : (constraints.maxWidth - 10) / 2;

                  return Wrap(
                    spacing: 10,
                    runSpacing: 10,
                    children: [
                      _KpiTile(
                        width: tileWidth,
                        label: 'RevPAR/día',
                        value: '\$${revParDailyUsd.toStringAsFixed(2)}',
                        hint: 'Promedio 30 días',
                        accent: OwnerTheme.gold,
                      ),
                      _KpiTile(
                        width: tileWidth,
                        label: '% Zero-Click',
                        value: '${autoReconciliationPct.toStringAsFixed(1)}%',
                        hint: '$autoVerifiedCount/$approvedPaymentsCount auto'
                            '${zeroClickCount > 0 ? ' ($zeroClickCount 0-click)' : ''}',
                        accent: OwnerTheme.available,
                      ),
                      _KpiTile(
                        width: tileWidth,
                        label: 'Horas ahorradas',
                        value: '${estimatedHoursSaved.toStringAsFixed(1)} h',
                        hint: '$staysCount estadías',
                        accent: OwnerTheme.cyan,
                      ),
                      _KpiTile(
                        width: tileWidth,
                        label: 'Room Service attach %',
                        value:
                            '${roomServiceAttachRatePct.toStringAsFixed(1)}%',
                        hint: 'Sobre estadías 30d',
                        accent: OwnerTheme.maintenance,
                      ),
                    ],
                  );
                },
              ),
              if (hasZeroData) ...[
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 9,
                  ),
                  decoration: BoxDecoration(
                    color: OwnerTheme.surface,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: OwnerTheme.border),
                  ),
                  child: Row(
                    children: [
                      Icon(
                        Icons.info_outline_rounded,
                        size: 17,
                        color: OwnerTheme.textSecondary,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          'Sin operaciones en los últimos 30 días. Los indicadores se actualizarán con tus próximas reservas.',
                          style: TextStyle(
                            fontSize: 12,
                            color: OwnerTheme.textSecondary,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              if (error != null) ...[
                const SizedBox(height: 10),
                Text(
                  error!,
                  style: TextStyle(
                    fontSize: 12,
                    color: OwnerTheme.occupied,
                  ),
                ),
              ],
            ],
            const SizedBox(height: 14),
            Wrap(
              spacing: 12,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              alignment: WrapAlignment.spaceBetween,
              children: [
                Text(
                  'CSV UTF-8 (UTC-4) para Excel / SENIAT · Sin datos personales',
                  style: TextStyle(
                    fontSize: 11.5,
                    color: OwnerTheme.textSecondary,
                  ),
                ),
                OutlinedButton.icon(
                  onPressed: (loading || exportingCsv) ? null : onExportCsv,
                  icon: exportingCsv
                      ? const SizedBox(
                          width: 15,
                          height: 15,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Icon(
                          Icons.download_outlined,
                          size: 18,
                          color: OwnerTheme.gold,
                        ),
                  label: const Text('Descargar / Copiar CSV Contable (30d)'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _KpiTile extends StatelessWidget {
  final double width;
  final String label;
  final String value;
  final String hint;
  final Color accent;

  const _KpiTile({
    required this.width,
    required this.label,
    required this.value,
    required this.hint,
    required this.accent,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      width: width,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: OwnerTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: OwnerTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11.5,
              fontWeight: FontWeight.w600,
              color: OwnerTheme.textSecondary,
            ),
          ),
          const SizedBox(height: 5),
          Text(
            value,
            style: TextStyle(
              fontSize: 19,
              fontWeight: FontWeight.w800,
              color: accent,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
          const SizedBox(height: 2),
          Text(
            hint,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 10.5,
              color: OwnerTheme.textSecondary,
            ),
          ),
        ],
      ),
    );
  }
}
