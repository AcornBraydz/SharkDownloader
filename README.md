# SharkDownloader 🦈

Aplicación web para descargar videos de YouTube, TikTok (sin marca de agua), Twitch, Kick, Instagram, Facebook, X/Twitter, Reddit, Vimeo, Dailymotion, tv.fakings.com, Pornhub y XNXX. El backend usa Node.js + [yt-dlp](https://github.com/yt-dlp/yt-dlp) + ffmpeg; el frontend, React + Vite.

Para Reddit, puedes pegar el enlace público directo del video en `https://v.redd.it/…`. Si Reddit exige iniciar sesión para consultar la publicación, la app necesita ese enlace directo para descargar el video sin una cuenta.

## Requisitos

- [Node.js](https://nodejs.org/) 20.3 o superior.
- Windows 10/11 (los scripts `.bat`). En macOS/Linux se puede usar con los comandos manuales.
- Opcional, recomendado para YouTube: [Deno](https://deno.com/) (`winget install DenoLand.Deno`). Las versiones recientes de yt-dlp lo usan para leer YouTube; sin él algunos formatos pueden no aparecer.
- Opcional, solo para compartir con un enlace público: [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (`winget install --id Cloudflare.cloudflared`).

## Uso rápido

| Archivo | Qué hace |
| --- | --- |
| `Iniciar_SharkDownloader.bat` | Uso local. Instala dependencias y compila la interfaz la primera vez, arranca el servidor y abre `http://localhost:3001`. |
| `Compartir_SharkDownloader.bat` | Igual, pero además crea un enlace público `https://….trycloudflare.com` protegido con la contraseña que escribas. |

Para cerrar, presiona `Ctrl + C` en la ventana y luego `S`. Así se cancelan las descargas en curso y se borran los temporales.

> Al compartir el enlace, las descargas de otras personas salen desde **tu** conexión e IP. Compártelo solo con gente de confianza. Descargar contenido puede ir contra los términos de servicio de las plataformas o los derechos de autor; úsalo de forma responsable.

## Instalación manual

```bash
cd backend
npm ci
cd ../frontend
npm ci
npm run build
cd ../backend
npm start            # http://localhost:3001
```

Desarrollo con recarga en caliente (dos terminales):

```bash
cd backend && npm start
cd frontend && npm run dev   # http://localhost:5173, con proxy de /api al backend
```

## Comandos útiles

| Carpeta | Comando | Para qué |
| --- | --- | --- |
| `backend` | `npm test` | Pruebas automáticas (validación de URLs, SSRF, formatos, API, autenticación) |
| `backend` | `npm run update-ytdlp` | Actualiza yt-dlp. Hazlo si YouTube o TikTok empiezan a fallar; el servidor avisa al arrancar si la versión tiene más de 45 días |
| `frontend` | `npm run lint` | Revisión de código del frontend |
| `frontend` | `npm run build` | Compila la interfaz en `frontend/dist` |

## Configuración (variables de entorno)

| Variable | Valor por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `3001` | Puerto del servidor |
| `HOST` | `127.0.0.1` | Interfaz de red. Por defecto solo acepta conexiones de esta computadora |
| `ACCESS_PASSWORD` | vacío | Si se define, todo el sitio pide contraseña (HTTP Basic) |
| `ENABLE_TUNNEL` | `0` | `1` crea el enlace público con cloudflared. Requiere `ACCESS_PASSWORD` |
| `OPEN_BROWSER` | `0` | `1` abre el navegador al arrancar |
| `EXTRA_ALLOWED_HOSTS` | vacío | Dominios adicionales permitidos, separados por coma (deben estar soportados por yt-dlp) |
| `MAX_CONCURRENT_DOWNLOADS` | `3` | Descargas simultáneas |
| `MAX_QUEUE_LENGTH` | `20` | Descargas en espera |
| `MAX_JOBS_PER_CLIENT` | `3` | Descargas activas por persona (IP) |
| `MAX_FILE_SIZE_MB` | `4096` | Tamaño máximo por archivo |
| `MIN_FREE_DISK_MB` | `2048` | Espacio libre mínimo para aceptar una descarga |
| `JOB_TIMEOUT_MS` | `3600000` | Tiempo máximo de una descarga (1 hora) |
| `COMPLETED_FILE_TTL_MIN` | `30` | Minutos que se guarda un archivo terminado si no se descarga |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` o `error` |

## Estructura

```
backend/
  server.js               Arranque, túnel opcional y cierre ordenado
  src/app.js              Express: seguridad (CSP), autenticación, estáticos
  src/routes/api.js       Endpoints /api
  src/security/           Validación de URLs, protección SSRF, autenticación
  src/extractors/         yt-dlp, TikTok, Fakings y selección de formatos
  src/services/           Cola de descargas y caché de análisis
  src/utils/              Archivos, descargas directas, procesos, semáforo
  test/                   Pruebas (node:test)
frontend/
  src/App.jsx             Interfaz
scripts/preparar.bat      Instalación y compilación automáticas
```

## API

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/api/info?url=…` | Analiza un video. Devuelve `infoId`, título, miniatura y formatos |
| `POST` | `/api/jobs` | Cuerpo `{ infoId, formatId }`. Crea una descarga y devuelve su `id` |
| `GET` | `/api/jobs/:id` | Estado: `pending`, `downloading`, `merging`, `completed`, `error`, `canceled` |
| `DELETE` | `/api/jobs/:id` | Cancela la descarga |
| `GET` | `/api/jobs/:id/file` | Descarga el archivo terminado |
| `GET` | `/api/preview/:infoId` | Vista previa (cuando el sitio ofrece un MP4 directo) |

Los errores tienen la forma `{ "code": "PRIVATE_VIDEO", "error": "mensaje en español" }`.
