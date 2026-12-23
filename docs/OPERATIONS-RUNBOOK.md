# StayPass — Manual Operativo 24/7 (Runbook de Incidentes y Contingencias)

> **Objetivo:** Mantener operación continua de cobros y accesos vehiculares/habitación ante fallas de nube, banco, electricidad o dispositivos físicos.
> **Principio rector:** *Nunca dejar a un huésped atrapado dentro del estacionamiento ni perder trazabilidad de un pago.*

---

## 1. Matriz Rápida de Severidad y SLA

| Nivel | Ejemplo | Impacto | Tiempo de respuesta |
| :---: | :--- | :--- | :---: |
| **SEV-1** | `GET /health/ready` devuelve `503` (BD caída) o `POST /access/validate` falla globalmente | No se validan QRs ni se registran reservas | `<10 min` |
| **SEV-2** | Puente Android BDV sin heartbeat `>2 min` o tasa BCV sin actualizar | Reservas pasan a revisión manual en vez de Zero-Click | `<30 min` |
| **SEV-3** | Controladora ESP32 / FAAC offline o fotocélula `SAFE` obstruida | Apertura manual desde app/panel o llave física FAAC | `<2 h` |
| **SEV-4** | Discrepancia en exportación CSV o alerta visual menor | Ningún bloqueo operativo | Siguiente día hábil |

---

## 2. Playbooks Paso a Paso

### Playbook A — Base de Datos Supabase Inalcanzable (`SEV-1`)
- **Síntoma:** `GET /health` devuelve `200`, pero `GET /health/ready` devuelve **`503 {"database":"unreachable"}`** y `/api/v1/hotels` da `500`.
- **Acción inmediata:**
  1. Abrir Supabase Dashboard → verificar si el proyecto está **Paused** (plan free) o en mantenimiento.
  2. Si está pausado, pulsar **Restore / Resume** y confirmar que `GET /health/ready` vuelva a `200` (en producción pagar **Supabase Pro** para eliminar la pausa automática).
  3. Verificar pooler: `DATABASE_URL` debe usar `:6543?pgbouncer=true` y `connection_limit=1` (Vercel) o `5` (Railway/Docker).
  4. **Contingencia en el hotel mientras se recupera:** El dueño/recepcionista autoriza ingresos con **pulso manual FAAC** o llave física y registra referencias de Pago Móvil en papel para cargarlos apenas regrese `200`.

### Playbook B — Puente Android BDV Sin Señal (`SEV-2`)
- **Síntoma:** En Panel → *Puente Android*, estado **OFFLINE** (`>120 s` sin heartbeat).
- **Causa más frecuente:** Teléfono receptor sin batería, ahorro de energía de Android mató el `NotificationListenerService`, o cambio de Wi-Fi/datos.
- **Acción inmediata:**
  1. Verificar que el teléfono esté conectado al cargador, con **Optimización de batería desactivada** para StayPass Panel y notificaciones push de BDV activas.
  2. Abrir la app StayPass Panel en el teléfono receptor y confirmar que el permiso *Acceso a notificaciones* siga concedido.
  3. Las notificaciones pendientes se guardan en cola offline FIFO y se reenvían automáticamente al reconectar (deduplicadas en backend por ventana de 24 h).
  4. **Mientras tanto:** Confirmar los pagos manualmente desde la app/panel (cada acción queda registrada en `AuditLog` como `PAYMENT_MANUAL_CONFIRM`).

### Playbook C — Barrera FAAC Offline o No Responde al QR (`SEV-3`)
- **Síntoma:** Tótem muestra rojo / timeout o `GET /access/iot/devices/:hotelId` muestra `online: false`.
- **Acción inmediata:**
  1. Revisar alimentación `5V/12V` del Mini-UPS y LED verde/rojo del ESP32.
  2. Usar **Diagnóstico Relé IP (Dry-Run)** en el Panel del Propietario para distinguir falla de red vs falla de relé.
  3. Medir continuidad entre **`COM`** y **`NO`** antes de tocar la bornera **`OPEN-A + GND`** de la central FAAC (jamás inyectar voltaje).
  4. Si la fotocélula `SAFE` (`GPIO33`) reporta `OBSTRUCTED` permanentemente, limpiar lentes o revisar cableado antes de reactivar cierre automático.
  5. **Emergencia eléctrica / bloqueo total:** Activar desbloqueo manual con llave triangular de la propia barrera FAAC.

### Playbook D — Sospecha de Token IoT / Bridge Comprometido (`SEV-1`)
- **Síntoma:** Tráfico anómalo a `/access/iot/heartbeat`, `/access/iot/offline-sync` o `/payments/webhook/bdv-notification`.
- **Acción inmediata:**
  1. Rotar `QR_SECRET_KEY` (si afecta IoT/QR/iCal) o `PAGO_MOVIL_WEBHOOK_SECRET` (si afecta puente bancario) en el host de la API y reiniciar.
  2. Revisar `audit_logs` y `access_logs` del hotel afectado en la ventana de tiempo sospechosa.
  3. Actualizar el token en el teléfono receptor Android / ESP32 del hotel correspondiente (recuerda que `bridgeToken` y `iotToken` tienen **separación estricta de dominio**: filtrar uno no compromete al otro).

### Playbook E — Disputa por Pago Móvil / Posible Fraude (`SEV-2`)
- **Acción:**
  1. Prohibido confiar en capturas de pantalla enviadas por WhatsApp.
  2. Verificar únicamente en el **estado de cuenta real del banco** (referencia completa + monto exacto en Bs con céntimos + hora).
  3. Confirmar que `bank_events` tenga `matchedPaymentId` único (el backend bloquea doble-reclamo atómico en BD).
  4. En caso de devolución, registrar el motivo en el soporte interno antes de marcar `REFUNDED` y conservar trazabilidad en `audit_logs`.

---

## 3. Rutina Preventiva Mensual (30 Minutos)
- [ ] **Simulacro de restauración (Restore Drill):** restaurar el último backup lógico/`pg_dump` en una base temporal y validar conteo de `hotels`, `reservations`, `payments` y `bank_events`.
- [ ] **Revisar `npm audit` y CVEs:** seguir [DEPENDENCY-UPGRADE-PLAN.md](DEPENDENCY-UPGRADE-PLAN.md) para parches críticos/altos.
- [ ] **Verificar `/api/v1/internal/cron`:** confirmar que reservas impagas (`>10 min`), estadías vencidas y habitaciones en `CLEANING >30 min` se estén liberando puntualmente.
- [ ] **Auditar tasas y `export.csv`:** comprobar que el cierre de mes en `UTC-4` (`America/Caracas`) cuadre contra los extractos bancarios del hotel piloto.
- [ ] **Revisar espacio en BD y errores `5xx`:** verificar que `otp_codes` y `refresh_tokens` expirados se estén limpiando.
