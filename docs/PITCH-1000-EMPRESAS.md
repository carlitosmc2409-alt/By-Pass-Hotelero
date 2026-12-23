# StayPass — Kit Comercial B2B y Pitch Deck *1.000 Empresas (Empresas Polar)*

> **Posicionamiento rector:** *Infraestructura Autónoma para la Hotelería Moderna.*
> **Fuente única de precios y fórmulas ROI:** `backend/src/modules/saas/saas.controller.js` (`SAAS_PLANS`, `HAAS_ADDONS`, `calculateRoiProjection`).
> **Regla de honestidad:** Cero métricas inventadas, cero clientes ficticios. Toda tracción futura va marcada entre corchetes `[...]`.

---

## 1. Pitch Deck de 10 Diapositivas — *1.000 Empresas (Empresas Polar)*

| # | Diapositiva | Titular Ejecutivo | Mensaje Clave |
| :---: | :--- | :--- | :--- |
| **1** | Portada | **StayPass: infraestructura autónoma para la hotelería moderna** | Pago Móvil BDV conciliado en segundos, llaves QR rotativas HMAC, barreras FAAC y limpieza aislada. `0%` comisión en reservas directas. |
| **2** | Problema | **Cada turno nocturno pierde dinero, tiempo y control en recepción** | Captures editables de Pago Móvil, cálculo manual de tasa BCV (`~8 min`/check-in), mermas no auditables (`6%` ref. ilustrativa) y nómina 24/7. |
| **3** | Solución | **Cobro conciliado, acceso liberado y limpieza coordinada sin fricción** | (1) Pago Móvil BDV Zero-Click con céntimos únicos. (2) QR `<45 s` sin obras o conectado a FAAC (`OPEN-A + GND`). (3) Rol Limpieza cero-finanzas. |
| **4** | Por qué ahora | **Tres condiciones de Venezuela que el software global no resuelve** | Pago Móvil domina (`~80%+` retail), tasa BCV diaria, y hardware ESP32 + GM65 `<$45` en componentes frente a motores FAAC de `$2,000+`. |
| **5** | Producto real hoy | **Plataforma auditada hoy (sin Figma-ware)** | PMS multi-rol, conciliación BDV idempotente, zona `UTC-4`, QR HMAC, `offline-sync`, iCal protegido, SSRF/IDOR parcheados y endpoints SaaS/ROI. *Pendiente transparente:* reactivar BD Pro, host persistente SSE y Meta WhatsApp Cloud API. |
| **6** | Modelo de negocio | **SaaS + HaaS + Marketplace opcional** | **Starter `$39/mes`** (15 hab, `+$2.50`, `0%` directo / `10%` discovery) · **Pro Autónoma `$89/mes`** (35 hab, `+$3.50`, `0%` / `8%`) · **Enterprise `$179/mes`** (80 hab, `+$3.00`, `0%` / `6%`). Add-on **HaaS FAAC: `$95` + `$29/mes`/carril** (`$260` compra). Fundador `-20%` trimestral. |
| **7** | Unit economics y ROI | **Se paga solo en días incluso en prueba de estrés** | Caso base (`20 hab`, `$18`, `2.0 turnos`, `6% fuga`, `1 carril`): bruto `$21,600/mes`, beneficio `$3,134`, costo `$118` → **`+$3,016/mes` (`26.56x`, payback `2 días`)**. *Estrés (`0%` lift, `3%` fuga):* `$758` vs `$118` → **`+$640/mes` (`6.42x`, payback `5 días`)**. |
| **8** | Tracción y hoja 90 días | **Punto cero transparente → 10 hoteles pagando en 90 días** | Hoy: `[0 hoteles pagando / X conversaciones]`. Días 1–30: `20` visitas → `3` pilotos Starter. Días 31–60: Meta WhatsApp API + `1` kit FAAC físico. Días 61–90: `8–10` hoteles pagando (`MRR $600–$900`, `GMV $60k–$120k/mes`, `2` casos reales). |
| **9** | Foso competitivo y riesgos | **4 capas hacia ventaja difícil de copiar** | (1) Flujo de caja/turnos → (2) Hardware HaaS en barrera → (3) Efecto red bilateral (tras `15+` hoteles/ciudad) → (4) Datos de rotación por hora. Riesgos mitigados: multi-banco, Mini-UPS + caché HMAC offline, host persistente, posicionamiento B2B sin estigma. |
| **10** | Qué pedimos a *1.000 Empresas* | **Mentoría, red comercial y capital semilla `[MONTO USD]`** | Uso de fondos: **45%** infra/producto P0-P1 · **35%** lote piloto kits HaaS FAAC · **20%** go-to-market directo y formalización. |

---

## 2. Secuencia de Ventas en Frío (`0` contactos → `10` hoteles pagando en 60 días)

- **Embudo matemático:** `10` hoteles pagando ÷ `60%` conversión de piloto = `16–17` pilotos de 14 días → `50–55` hoteles abordados (~`1` visita/día hábil).
- **Mejor horario presencial:** Martes a jueves, **9:30–11:30 a. m.** o **2:30–4:30 p. m.**

### Guión presencial de 20 segundos
> *"[Nombre], buenos días, soy [Tu Nombre]. Te robo 20 segundos: ¿cómo verifican hoy los Pago Móvil de las 11 p. m. —les toca revisar capture y calcular BCV a mano? Construimos StayPass en Venezuela: confirma BDV solo, libera la habitación por QR y te muestra cada entrada en el celular sin mostrarle montos a limpieza. Si tienes 3 minutos, te lo muestro aquí mismo en mi teléfono."*

### Secuencia WhatsApp (corto, sin spam)
- **Día 1:** *Hola [Nombre], soy [Tu Nombre], pasé hoy por [Hotel]. StayPass confirma tus Pago Móvil BDV en automático (tasa BCV incluida) y bloquea cada ingreso en tu celular sin cambiar barreras ni mostrar datos de huéspedes. ¿Te sirve un demo de 3 min este [día] o prefieres el cálculo para tus [N] habitaciones?*
- **Día 3:** *[Nombre], para [N] habitaciones a ~$[Tarifa], solo frenar 3% de merma paga varias veces el plan desde $39/mes (0% comisión en tus reservas). Responde "CALCULO" y te mando tu proyección.*
- **Día 7:** *Hola [Nombre]. Una duda común: si se va la luz/internet o el personal no maneja sistemas, StayPass tiene respaldo offline y limpieza usa 2 botones grandes (1 min de curva). ¿Probamos la próxima semana o el mes que viene?*
- **Día 14:** *[Nombre], para no saturarte: cierro esta semana los cupos del piloto sin costo de 14 días en [Ciudad]. ¿Te guardo espacio esta quincena o te aviso cuando sumemos tu banco actual?*

### Cadencia de conversión del piloto (14 días → ≥60% pago)
- **Día 0:** Instalación guiada en 24 h (habitaciones, BDV, alias limpieza, prueba real `Bs 1,00`) + agendar reunión Día 12.
- **Día 3:** Revisar trabas con teléfono receptor BDV o limpieza (resolver `<2 h`).
- **Día 7:** Enviar resumen real desde `/api/v1/saas/hotels/:id/analytics` (reservas, `% Zero-Click`, horas ahorradas).
- **Día 12:** Reunión de 15 min con sus propios números → oferta **Hotel Fundador (`-20%` trimestral: `$31.20 / $71.20 / $143.20`/mes)**.
- **Día 14:** Decisión binaria (pago o retiro ordenado + exportación CSV + feedback literal).

---

## 3. Acuerdo Corto de Hotel Fundador (1 Página)

- **Objeto:** Piloto paralelo de **14 días calendario** sin costo ni permanencia, sin modificar cerraduras ni barreras.
- **Aporte StayPass:** Alta en 24 h, conciliación BDV Zero-Click, QR HMAC, rol limpieza cero-finanzas, soporte prioritario WhatsApp y **0% comisión directa**.
- **Aporte Hotel:** Tarifas/habitaciones, teléfono Android receptor BDV, 1 contacto interno y reunión de cierre Día 12. Autoriza uso de métricas **agregadas y anónimas** (cero PII de huéspedes).
- **Tarifa Fundador opcional (−20% trimestral):** Starter `$31.20/mes` (`$93.60/trim`) · Pro `$71.20/mes` (`$213.60/trim`) · Enterprise `$143.20/mes` (`$429.60/trim`). HaaS FAAC opcional: `$95` + `$29/mes`/carril.
- **Salida limpia:** Si no continúa al Día 14, `$0` penalización y entrega de respaldo CSV. StayPass **no custodia dinero de estadías**.
- **Aceptación simple:** Firma o respuesta *"ACEPTO ACUERDO FUNDADOR STAYPASS"* por WhatsApp.

---

## 4. Plantilla de Caso de Estudio (1 Página)

1. **Perfil:** `[Posada / Boutique / Auto-hotel]` · `[N]` hab. · `[Ciudad]` · Banco `[BDV]` · Plan `[Starter/Pro]`.
2. **Antes:** `[min/check-in]`, `[fugas estimadas]`, `[sin control de extensiones/room service]`.
3. **Implementación (24 h):** Fecha + prueba real + (opcional) conexión `OPEN-A + GND` en FAAC.
4. **Resultados reales (`/analytics`, 14/30 días):** Check-in antes vs después · Estadías · Ingresos USD/Bs · `% Zero-Click` · Extensiones/Room Service · Horas ahorradas · Payback.
5. **Cita textual:** *"[1–2 frases reales del dueño/gerencia]"* (nombrado o anónimo).
6. **CTA:** Piloto 14 días sin riesgo · WhatsApp `[+58 XXX-XXX-XXXX]` · `[dominio-propio]`.

---

## 5. Checklist de Higiene de Marca (antes de Día 1 comercial)
- [ ] Reactivar Supabase Pro (sin auto-pausa) + confirmar `GET /health/ready` → `200 OK`.
- [ ] Adquirir dominio propio (`staypass.app` / `getstaypass.com`) para salir de `by-pass-hotelero.vercel.app`.
- [ ] Reemplazar el WhatsApp de ejemplo `584121234567` en `docs/pitch-landing.html` por WhatsApp Business verificado.
- [ ] Completar `[MONTO SOLICITADO USD]` en la Diapositiva 10 antes de postular a *1.000 Empresas*.
