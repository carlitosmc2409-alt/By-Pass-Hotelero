# StayPass — Dossier Comercial, Pricing y Playbook de Ventas (Venezuela → LATAM)

> **Propuesta en 1 línea:** *El sistema operativo autónomo que cobra por Pago Móvil automáticamente, abre puertas y barreras FAAC con QR, y blinda la privacidad de tus huéspedes y tus ingresos — sin depender de recepción.*

---

## 1. Arquitectura de Precios (Fuente única: `GET /api/v1/saas/plans`)

| Plan | Mensualidad | Hab. Incluidas | Hab. Extra | Comisión Directa | Ideal Para |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Starter (Sin Hardware)** | **\$39/mes** | 15 | \$2.50/mes | **0%** | Posadas, moteles y hoteles boutique que quieren empezar hoy sin obras |
| **Pro Autónoma** ⭐ | **\$89/mes** | 35 | \$3.50/mes | **0%** | Moteles de alta rotación, barreras FAAC, Room Service pasaplatos y analítica |
| **Enterprise / Cadena** | **\$179/mes** | 80 | \$3.00/mes | **0%** | Cadenas multi-sede, API abierta, SLA 99.9% y onboarding presencial |

### Add-on Estrella: Kit Tótem Vehicular HaaS (Elimina la barrera de inversión)
- **Opción Comodato / HaaS:** **\$95** instalación/puesta en marcha + **\$29/mes** por carril FAAC *(incluye ESP32, lector óptico 2D GM65, relé de contacto seco `OPEN-A + GND`, mini-UPS y reemplazo por garantía)*.
- **Opción Compra Directa:** **\$260 USD** por carril.

> **Política de Confianza Radical:** **0% de comisión** sobre las reservas de los clientes que ya llegan a tu hotel. En el futuro marketplace **StayPass Discovery**, solo cobramos **6%–10%** únicamente cuando te enviamos un **huésped nuevo** que te descubrió en la app.

---

## 2. Oferta de Lanzamiento para los Primeros 10 Hoteles ("Piloto Cero Riesgo")

> *"Instalamos StayPass en tu hotel en 24 horas **sin cambiar tu barrera ni tus cerraduras** (Plan Starter). Lo pruebas 14 días reales en paralelo con tu operación. Si no automatizas tus cobros de Pago Móvil y ahorras tiempo de recepción, te vas sin pagar \$1."*

**Condición del piloto (para nosotros):**
1. Acceso a métricas agregadas (sin PII de huéspedes) para caso de estudio anónimo.
2. Si le funciona, firma compromiso trimestral con 20% de descuento de Fundador (*Founding Hotel*).
3. Un video o testimonio de 30 segundos del gerente/dueño (oro puro para vender al hotel #4 al #50).

---

## 3. Guión de Demo en Vivo (3 Minutos — Sin Diapositivas)

1. **Segundo 0–30 (El Dolor):** *"Hoy cuando te pagan por Pago Móvil a las 11 PM, alguien tiene que ver un capture que se puede falsificar, calcular tasa BCV y anotar en un cuaderno. Y cuando no ves la caja, no sabes si entraron 18 carros o 22."*
2. **Segundo 30–90 (El Momento Wow — Zero-Click BDV):** Crea una reserva en la app de huésped → muestra el monto exacto en Bs con céntimos únicos → dispara el Push BDV → **en 1 segundo aparece la llave QR sin tocar ningún botón**.
3. **Segundo 90–130 (Control Físico y Cero Fugas):** Abre el tótem (`:8083`) y escanea el QR: se levanta la **barrera FAAC**, se registra la hora exacta y el ingreso queda bloqueado en tu celular. Muestra la vista **Limpieza** (`camarera1`): la camarera solo ve qué habitación limpiar y qué pedido dejar en pasaplatos — **cero montos, cero datos del cliente**.
4. **Segundo 130–180 (Cierre con Calculadora ROI):** Abre [`docs/pitch-landing.html`](pitch-landing.html), coloca **el número real de habitaciones y tarifa de su hotel** y deja que ÉL vea cuántos dólares pierde al mes por fugas + lentitud vs \$89/mes de StayPass. *"Empezamos este martes sin tocar una sola puerta."*

---

## 4. Respuestas a las 5 Objeciones Más Frecuentes

| Objeción del Dueño | Respuesta Directa |
| :--- | :--- |
| **"Aquí siempre se va la luz / el internet."** | El kit lleva Mini-UPS 12V/5V y caché offline HMAC en el ESP32: los QRs activos abren incluso sin internet y sincronizan el registro al volver la red. Además, si hay contingencia bancaria, recepción/dueño tiene botón de aprobación manual auditada. |
| **"No quiero comprar barreras nuevas."** | No hace falta. StayPass se conecta por **contacto seco (`OPEN-A` + `GND`)** a cualquier barrera FAAC existente (`615`, `B614`, `620`, `B680H`) o funciona **sin barrera** (Plan Starter) desde el día 1. |
| **"Mis clientes no quieren dar su nombre en un hotel."** | Exactamente por eso existimos. **El dueño, la recepción en modo discreto y las camareras jamás ven el nombre ni la cédula del huésped.** Además, la app tiene **Modo Camuflaje (Calculadora)** para el huésped. |
| **"¿Qué pasa si mis empleados no saben usar tecnología?"** | El tablero de limpieza tiene 2 botones grandes (*"Lista"* y *"Entregado en pasaplatos"*). Se aprende en 60 segundos. |
| **"¿Cuánto me vas a quitar por cada reserva?"** | **0%.** Tus clientes son tuyos. Pagas solo una mensualidad fija en USD/Bs BCV que se paga sola en los primeros 2 a 4 días del mes. |

---

## 5. Plantillas de Primer Contacto (WhatsApp / Visita en Frío)

### Mensaje WhatsApp (corto, sin spam, enfocado en dinero y control)
> *Hola [Nombre], soy [Tu Nombre] de StayPass. Ayudamos a moteles y hoteles boutique en [Ciudad] a **confirmar pagos de Pago Móvil en automático (sin revisar captures falsos)** y controlar cada entrada en tiempo real desde el celular, incluso con barreras FAAC y sin mostrar datos del huésped.*
> *¿Te robo 3 minutos esta semana para enseñarte la demo en vivo con un celular? Si te hace sentido, te dejamos 14 días de piloto sin riesgo.*

### Checklist de Onboarding en 24 Horas
- [ ] Alta de hotel, habitaciones, tarifas por hora/noche y amenidades + fotos reales.
- [ ] Configuración de cuenta receptora Pago Móvil BDV + instalación APK Puente Android en teléfono receptor dedicado.
- [ ] Alta de alias/PIN para equipo de limpieza (rol cero finanzas).
- [ ] Prueba de punta a punta de 1 reserva real por Bs 1,00 / tarifa mínima + validación de QR.
- [ ] (Si plan Pro con hardware) Diagnóstico `Dry-Run` del relé IP + prueba con multímetro en `COM`/`NO` antes de conectar a `OPEN-A + GND` de la central FAAC.
- [ ] Entrega de tarjeta QR de mostrador / guía de 1 página para empleados.

---

## 6. Métricas Clave para *1000 Empresas (Empresas Polar)* e Inversionistas

Presentar **números reales y verificables**, jamás proyecciones infladas:
1. **Nombre sugerido para convocatoria:** **StayPass — Infraestructura Autónoma para la Hotelería Moderna** *(tono B2B/fintech/logística, atractivo y serio para ejecutivos de Empresas Polar, evitando sonar solo a "app de moteles")*.
2. **KPIs del tablero (`GET /api/v1/saas/hotels/:id/analytics`):**
   - **GMV Mensual Procesado** (USD y Bs conciliados).
   - **% Conciliación Automática Zero-Click** (meta: `>90%`).
   - **Tiempo de Check-in** (`8 min` manual → `<45 seg` autónomo).
   - **Attach Rate de Room Service** (`%` de estadías con pedido adicional en pasaplatos).
   - **Horas Operativas Ahorradas / mes**.
   - **Retención Mensual / Payback CAC** (meta: recuperar el costo de instalar cada hotel en `<45 días`).
