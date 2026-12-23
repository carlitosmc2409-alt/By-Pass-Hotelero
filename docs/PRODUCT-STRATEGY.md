# StayPass — Estrategia de Producto, Escalabilidad y Plan de Dominio de Mercado (2027)

> **Diagnóstico honesto basado en auditoría de código real y prueba en vivo (`2026-12-23`)**
> Este documento unifica la visión técnica y la comercial para convertir a **StayPass** de un prototipo avanzado a una plataforma SaaS rentable, escalable y defendible en Venezuela y Latinoamérica.

---

## 1. Auditoría de Producción (`production-audit`)

**Estado previo:** `52/100 (Bloqueado para clientes reales)` → **Tras correcciones de esta sesión:** `70/100 (Listo para piloto controlado una vez reactivada la BD)`

### Hallazgo Crítico en Vivo
- `GET https://by-pass-hotelero.vercel.app/health` devolvía `200 OK`, **pero** `GET /api/v1/hotels` devolvió **`HTTP 500 PrismaClientInitializationError`** y localmente Prisma reportó: `Can't reach database server at aws-0-us-east-1.pooler.supabase.com:6543`.
- **Causa más probable:** proyecto Supabase free-tier pausado por inactividad (o credenciales vencidas).
- **Acción inmediata requerida por el fundador:** reactivar el proyecto en Supabase Dashboard (y pasar a **Supabase Pro** antes del primer hotel pagando, porque la pausa automática mata hoteles en producción). Ya agregamos `GET /health/ready` que verifica `SELECT 1` real y devuelve `503` si la BD cae.

### Riesgos de Código Ya Corregidos en Esta Sesión
1. **IDOR multi-tenant en reservas y pedidos** (`reservations.controller.js`): un `OWNER` podía leer reservas o pedidos Room Service de otro hotel con solo conocer el UUID. Corregido validando `hotel.ownerId === request.user.id`.
2. **Desalineación RBAC del rol `RECEPTIONIST`**: las rutas permitían `RECEPTIONIST` pero `payments.controller.js`, `access.controller.js` y `reservations.controller.js` rechazaban al recepcionista. Corregido y estrictamente acotado a su propio `hotelId`.
3. **CORS abierto en producción** (`origin: true` con `credentials: true`) y cabecera `x-hotel-iot-token` faltante. Corregido con allowlist en producción y headers completos.
4. **Reseñas infladas artificialmente** (`reviews.controller.js` sumaba `+ 38` y mostraba 3 reseñas falsas fijas a todo hotel nuevo). Eliminado: reputación 100% honesta y verificable.
5. **Feed iCal sin autenticación** (`integrations.controller.js`): cualquiera con el `hotelId` podía scrapear ocupación en tiempo real. Protegido con token HMAC `?key=<icalFeedToken>`.
6. **Cierre diario en UTC en vez de Venezuela (`UTC-4`)**: a partir de las 8:00 p.m. VET, `revenueTodayUsd` se reiniciaba en el dashboard. Corregido con `utils/timezone.js` (`America/Caracas`).
7. **Idempotencia en `BankEvent`** (`paymentVerifier.js`): reintentos del puente Android BDV podían duplicar eventos bancarios. Deduplicado por `(hotelId, reference, amountVes)` en ventana de 24h.
8. **Hardening de Auth y Rate Limits**: límites estrictos por ruta en logins/OTP/reset, limpieza del código plano en `PASSWORD_RESET`, revocación de `refreshTokens` al cambiar clave, validación de cuenta activa en `refreshAccessToken`, y comparaciones timing-safe para webhooks/cron.
9. **Cron en entornos serverless**: agregado `POST /api/v1/internal/cron` autenticado con `CRON_SECRET` porque Vercel no ejecuta `node-cron` en background.

### Deuda Técnica Pendiente Antes de Escalar >10 Hoteles
| Prioridad | Brecha Real | Impacto si no se resuelve | Solución Recomendada |
| :---: | :--- | :--- | :--- |
| **P0** | **Estado en memoria en Vercel serverless** (`eventBus.js`, `iotRegistry.js`, `bdvBridgeStatusByHotel`) | En producción serverless, SSE se corta y las controladoras IoT/BDV "desaparecen" entre invocaciones | **Mover backend Fastify/SSE a Railway/Fly.io/VPS (\$5–10/mes)** con proceso persistente (o migrar pub/sub a Supabase Realtime/Upstash Redis) |
| **P0** | **Staff y Reseñas dentro de JSON (`hotel.settings`)** | Difícil indexar, auditar, buscar por alias sin iterar hasta 25 hoteles haciendo `bcrypt.compare` | Migrar a tablas Prisma normalizadas: `HotelMember`, `Review`, `IotDevice`, `Subscription`, `AuditLog` |
| **P1** | **Archivos Flutter monolíticos** (`owner_dashboard_screen.dart`: 4,534 líneas; `hotels_screen.dart`: 2,057 líneas) | Alto costo de iteración y regresiones visuales | Refactorizar por tabs/widgets en el sprint post-piloto (no antes de cerrar los primeros 3 clientes) |
| **P1** | **`owner_panel` no redirige `RECEPTIONIST`** | En web, un recepcionista cae en vista equivocada | Separar rutas o integrar `ReceptionistDashboardScreen` en `owner_panel/lib/main.dart` |
| **P1** | **WhatsApp OTP en consola (Twilio no activo)** | Nuevos huéspedes no pueden verificarse solos en producción | Conectar Meta WhatsApp Cloud API (más barato que Twilio en Venezuela) + fallback SMS/Email |
| **P2** | **Dependencia única en BDV** | Hoteles que usan Banesco/Mercantil/Provincial/BNC no pueden automatizar | Construir parser multi-banco en `paymentVerifier.js` (arquitectura de adaptadores por banco) |

---

## 2. Diagnóstico de Producto (`product-lens`)

### 1. ¿Para quién es (ICP exacto)?
- **Beachhead (Primeros 100 clientes):** Dueños/administradores de **moteles, auto-hoteles, posadas urbanas y hoteles boutique de 10 a 45 habitaciones** en Venezuela (Caracas, Valencia, Maracay, Barquisimeto, Lechería, Margarita) que operan por horas y/o noches y sufren:
  1. Fugas de efectivo / robos hormiga en caja y recepción.
  2. Cuellos de botella verificando capturas falsas de Pago Móvil.
  3. Clientes que valoran discreción y rapidez (cero filas, cero entrega de cédula en mostrador).
  4. Costos de nómina nocturna (recepcionista 24/7).
- **No-ICP al inicio:** Hoteles 5 estrellas internacionales atados a Oracle Opera / SAP / agencias GDS.

### 2. ¿Por qué AHORA?
- **Pago Móvil** se volvió el riel dominante del consumo cotidiano en Venezuela (~80%+ transacciones retail locales) con **tasa BCV cambiante todos los días**.
- Los PMS internacionales (Cloudbeds, Little Hotelier, Amenitiz) **no concilian Pago Móvil automático**, **no bloquean tasa BCV por 10 min con céntimos únicos** y **no cobran en USD/Bs híbrido**.
- El hardware IoT (ESP32 + lector 2D GM65 + relé contacto seco) cuesta **<\$45 en componentes**, permitiendo automatizar barreras FAAC existentes sin reemplazar el motor de \$2,000+.

### 3. ¿Cómo se construye un MONOPOLIO real (y no solo una app más)?
Un código QR solo **es copiable**. Un monopolio se construye apilando **4 fosos defensivos (moats)** en orden secuencial:

```mermaid
flowchart TB
  W["Fase 1 · La Cuña (Meses 0-6)\nPago Móvil Zero-Click + QR + Limpieza Cero-Finanzas\n(Sin hardware obligatorio)"]
  O["Fase 2 · Sistema Operativo Indispensable (Meses 6-15)\nMulti-banco (BDV/Banesco/Mercantil/Zelle) + HaaS FAAC\n+ Fiscal/SENIAT + Analítica RevPAR + Multi-sede"]
  N["Fase 3 · Efecto Red y Monopolio (Meses 15-36)\nMarketplace Discreto StayPass (demanda directa)\n1 sola cuenta verificada del huésped en +200 hoteles"]
  D["Fase 4 · Foso Financiero y de Datos (Año 3+)\nPrecios dinámicos por IA según demanda/hora\nAnticipos/crédito a hoteles basados en GMV real"]
  W --> O --> N --> D
```

1. **Foso de Flujo de Dinero (Switching Cost alto):** Cuando el hotel concilia el 95% de sus ingresos, turnos de limpieza y acceso vehicular dentro de StayPass, cambiar de proveedor implica **detener su caja y sus barreras**.
2. **Foso de Hardware HaaS (Lock-in físico):** Ofrecer el Kit Tótem FAAC en comodato/cuota mensual (\$29/mes + \$95 instalación) elimina la barrera de entrada de capital en Venezuela y nos convierte en dueño del riel físico en la entrada del estacionamiento.
3. **Foso de Efecto Red Bilateral (El verdadero monopolio):** Un huésped que ya instaló StayPass y verificó su Pago Móvil en el Hotel A **reserva con 1 clic en el Hotel B**. Cada nuevo hotel hace la app más valiosa para el huésped, y cada nuevo huésped baja el costo de adquisición de los hoteles.
4. **Foso de Datos Propios (Pricing Intelligence):** Nadie en Venezuela tiene un índice real en tiempo real de ocupación por hora, ticket promedio, elasticidad de tarifa y rotación por ciudad en el segmento de hoteles/moteles.

### 4. Anti-Goals (Qué NO construir en los próximos 90 días)
- ❌ **Biometría facial/dactilar** (fricción legal, costo de hardware y rechazo de usuarios que buscan privacidad).
- ❌ **App nativa iOS desde el día 1** (priorizar Android APK + Web/PWA; en Venezuela ~85% del parque móvil es Android).
- ❌ **Integración directa con GDS/Amadeus/Sabre** (iCal protegido cubre Booking/Airbnb para el segmento objetivo).
- ❌ **Marketplace abierto antes de tener 15+ hoteles activos en una misma ciudad** (un marketplace vacío destruye la confianza).

---

## 3. Priorización ICE (Próximos 90 Días)

| Prioridad | Iniciativa | Impacto (1-5) | Confianza (1-5) | Esfuerzo (1-5) | ICE | Tipo |
| :---: | :--- | :---: | :---: | :---: | :---: | :--- |
| **1** | Reactivar Supabase + Migrar API/SSE a host persistente (Railway/Fly) | 5 | 5 | 2 | **12.5** | Infra |
| **2** | **Onboarding guiado de 10 hoteles piloto** (Oferta 14 días sin riesgo + Demo en vivo) | 5 | 4 | 2 | **10.0** | Comercial |
| **3** | **WhatsApp Cloud API (Meta) real** para OTP y alertas silenciosas | 5 | 4 | 2 | **10.0** | Producto |
| **4** | **Parser Multi-Banco** (Banesco, Mercantil, Provincial, BNC + Binance/Zelle) | 5 | 4 | 3 | **6.7** | Foso |
| **5** | **Exportación CSV/PDF de cierre diario y mensual** (contabilidad / SENIAT-ready) | 4 | 5 | 3 | **6.7** | B2B |
| **6** | **Reemplazar JSON `hotel.settings` por tablas Prisma (`HotelMember`, `Review`, `IotDevice`, `Subscription`)** | 4 | 5 | 4 | **5.0** | Escala |
| **7** | **Facturación SaaS recurrente y control de suscripción** (bloqueo suave tras mora + aviso automático) | 5 | 4 | 4 | **5.0** | Ingresos |
| **8** | **Empaquetar Kit HaaS FAAC v1** (2 unidades físicas de prueba en campo con ESP32 + GM65 + UPS) | 5 | 4 | 4 | **5.0** | Hardware |
| **9** | **Landing pública con Calculadora ROI + SEO local** (`docs/pitch-landing.html` publicada en dominio `.com` / `.app`) | 4 | 4 | 3 | **5.3** | Comercial |
| **10** | **Refactorizar pantallas Flutter gigantes** (`owner_dashboard_screen.dart` 4.5k líneas) | 3 | 5 | 4 | **3.8** | DX |

> **Nota:** Las iniciativas **#9 (Calculadora ROI API + Landing)**, **#1 parcial (`/health/ready` + cron serverless)** y la **base comercial de planes (`/api/v1/saas/plans`, `/api/v1/saas/roi-calculator`, `/api/v1/saas/hotels/:id/analytics`)** ya quedaron implementadas en el código de esta sesión.

---

## 4. Arquitectura Objetivo para Escalar a 500+ Hoteles

- **Capa Web/Móvil:** Dominio propio (`staypass.app` o `getstaypass.com` — **nunca** `by-pass-hotelero.vercel.app` para clientes reales), Flutter Web en Vercel/Cloudflare Pages, Android APKs firmados en Google Play / portal OTA con auto-actualización.
- **Capa API + SSE + Cron:** Un único servidor Fastify persistente en **Railway / Fly.io / VPS gestionado** (multi-instancia con **Redis Pub/Sub** al superar 100 hoteles concurrentes).
- **Capa Datos:** PostgreSQL gestionado (Supabase Pro con backups diarios PITR + índices por `(hotelId, status, checkOut)`).
- **Capa Pagos & Confianza:** Adaptadores bancarios desacoplados (`BDV`, `Banesco`, `Mercantil`, `Provincial`, `Zelle`, `Binance Pay`), `BankEvent` idempotente, auditoría inmutable (`AuditLog`).
- **Capa IoT:** ESP32 con caché local de tokens (lista blanca firmada HMAC para abrir incluso sin internet!) y cola FIFO offline-sync (`POST /api/v1/access/iot/offline-sync` ya existe!).

---

## 5. Plan de Ejecución 30 / 60 / 90 Días (Solo Founder)

### Días 1–30: Estabilidad y Primeros 3 Pilotos Pagos
- [ ] Reactivar Supabase y migrar a plan sin auto-pausa al cerrar el piloto #1.
- [ ] Mover backend de Vercel serverless a host persistente (o activar Vercel Cron/QStash apuntando a `POST /api/v1/internal/cron`).
- [ ] Comprar dominio propio (`staypass.ve` / `staypass.app`) y publicar `docs/pitch-landing.html`.
- [ ] Visitar **20 hoteles/moteles** en tu ciudad usando el guión de `docs/COMMERCIAL-ONE-PAGER.md`. Meta: **3 pilotos activos** (plan Starter sin hardware = cero excusas de instalación).

### Días 31–60: Validación de Campo y Primer Tótem FAAC Real
- [ ] Activar Meta WhatsApp Cloud API para OTP.
- [ ] Medir en los 3 pilotos: `% pagos conciliados Zero-Click`, tiempo de check-in, rotación diaria e ingresos recuperados.
- [ ] Instalar **1 Kit HaaS FAAC físico** (ESP32 + GM65 + Relé contacto seco + fotocélula SAFE) en el mejor piloto y grabar un **video demo de 60 segundos** (el mejor activo de ventas que existe).
- [ ] Incorporar soporte multi-banco (Banesco / Mercantil) si lo piden >=2 hoteles.

### Días 61–90: Tracción para Capital / *1000 Empresas (Empresas Polar)*
- [ ] Llegar a **8–10 hoteles pagando** (`MRR ~$600–$900 USD/mes` con GMV procesado >`\$60,000–\$120,000/mes`).
- [ ] Documentar **2 casos de estudio reales** con números antes/después (fugas detectadas, horas ahorradas, % de extensión de estadía).
- [ ] Presentar postulación a **1000 Empresas / aceleradoras LATAM** con tracción medible, no solo diapositivas.
