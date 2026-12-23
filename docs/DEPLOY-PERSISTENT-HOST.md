# Despliegue Persistente — StayPass Backend (Railway / Fly.io / VPS)

> **¿Por qué salir de Vercel Serverless para la API?**
> En serverless, los streams **SSE en tiempo real** se cortan, `node-cron` nunca corre en background y las conexiones PostgreSQL sufren *cold starts*. Un único contenedor persistente de **\$5–\$10/mes** resuelve las tres limitaciones de golpe y mantiene latencia `<40 ms` para barreras FAAC y Pago Móvil BDV.

---

## Opción A — Railway (Más rápida, ~5 minutos)

1. Crea un proyecto nuevo en [railway.app](https://railway.app) → **Deploy from GitHub repo** → selecciona `By-Pass-Hotelero`.
2. Configura **Root Directory:** `backend` (detectará automáticamente [Dockerfile](file:///c:/Users/cjver/OneDrive/Documentos/claude-memory-2026-11-05/projects/Sistema%20PMS%20y%20Check-in%20Biom%C3%A9trico%20Hotelero/backend/Dockerfile)).
3. Configura las variables de entorno en Railway:
   - `NODE_ENV=production`
   - `PORT=3000`
   - `HOST=0.0.0.0`
   - `DATABASE_URL=<Supabase Transaction Pooler :6543?pgbouncer=true&connection_limit=5&pool_timeout=20>`
   - `JWT_SECRET=<64 hex>` · `JWT_REFRESH_SECRET=<64 hex distinto>`
   - `QR_SECRET_KEY=<64 hex distinto>` · `DATA_ENCRYPTION_KEY=<64 hex exactos>`
   - `PAGO_MOVIL_WEBHOOK_SECRET=<64 hex>` · `CRON_SECRET=<64 hex>`
   - `PAYMENT_MODE=bdv_notification` *(prohibido `simulated` en producción)*
   - `PUBLIC_APP_URL=https://api.tudominio.com`
   - `CORS_ORIGINS=https://panel.tudominio.com,https://app.tudominio.com`
   - `WHATSAPP_PROVIDER=meta` + `META_WHATSAPP_TOKEN` + `META_PHONE_NUMBER_ID` *(o `twilio`)*
   - `RESEND_API_KEY` + `EMAIL_FROM`
4. En **Settings → Networking**, genera dominio HTTPS (o conecta `api.staypass.app`).
5. Verifica:
   - `GET https://api.tudominio.com/health` → `200 OK`
   - `GET https://api.tudominio.com/health/ready` → `200 {"status":"ready","database":"ok",...}`

---

## Opción B — Docker / VPS propio (Hetzner / DigitalOcean / Lightsail)

```bash
cd backend
docker build -t staypass-api:latest .
docker run -d \
  --name staypass-api \
  --restart unless-stopped \
  --env-file .env.production \
  -p 127.0.0.1:3000:3000 \
  staypass-api:latest
```

Coloca **Caddy** o **Nginx** delante con TLS automático (`proxy_buffering off;` y `proxy_read_timeout 3600s;` en `/api/v1/events/stream` para mantener SSE vivo).

---

## Checklist de Conmutación sin Caída
- [ ] Reactivar **Supabase Pro** (elimina auto-pausa de 7 días + activa backups diarios).
- [ ] Ejecutar migración Prisma v2 según [PRISMA-V2-MIGRATION-GUIDE.md](PRISMA-V2-MIGRATION-GUIDE.md).
- [ ] Verificar `GET /health/ready` → `200`.
- [ ] Apuntar `API_BASE_URL` en compilación Flutter Web/APK (`--dart-define=API_BASE_URL=https://api.tudominio.com/api/v1`) y en firmware ESP32.
- [ ] Mantener `panel.tudominio.com` (Flutter Web estático) en Vercel/Cloudflare Pages — gratis y global.
