# SharkDownloader 🦈

Aplicación web para descargar videos de YouTube, TikTok (sin marca de agua), Twitch, Kick, Instagram, Facebook, X/Twitter, Reddit, Vimeo, Dailymotion, tv.fakings.com, Pornhub, XNXX, XVideos, Superporn, xHamster, MuyZorras, videospornogratisx.net y Erome. El backend usa Node.js + [yt-dlp](https://github.com/yt-dlp/yt-dlp) + ffmpeg; el frontend, React + Vite.

Para Reddit, puedes pegar el enlace público directo del video en `https://v.redd.it/…`. Si Reddit exige iniciar sesión para consultar la publicación, la app necesita ese enlace directo para descargar el video sin una cuenta.

## Instalar en Windows

1. En Windows 10 u 11 de 64 bits (x64), instala **Node.js 24 LTS** con su instalador de Windows. El instalador incluye npm y añade Node.js al PATH. [Descargar Node.js](https://nodejs.org/en/download/)
2. Descarga **Shark-Downloader-Windows-x64.zip** y extrae todo el contenido a una carpeta propia, por ejemplo `Documentos\SharkDownloader`. Mantén el ejecutable, su archivo `.config` y las carpetas del ZIP juntos. [Descargar la versión para Windows](https://github.com/AcornBraydz/SharkDownloader/releases/latest/download/Shark-Downloader-Windows-x64.zip)
3. Abre **Shark Downloader.exe**. En el primer arranque, la aplicación necesita internet para instalar sus dependencias, incluidos FFmpeg y yt-dlp. Espera a que aparezca el campo para pegar el enlace.
4. Si Windows indica que falta **Microsoft Edge WebView2**, instala el **Evergreen Runtime** y vuelve a abrir la aplicación. [Descargar WebView2](https://developer.microsoft.com/microsoft-edge/webview2/#download)

Para YouTube también se recomienda instalar **Deno** con `winget install --id DenoLand.Deno -e` y volver a abrir la aplicación. [Instalar Deno](https://docs.deno.com/runtime/getting_started/installation/)

## Usar la aplicación

1. Pega la URL del video y pulsa **Analizar**.
2. Elige la calidad y pulsa **Descargar**. El progreso aparece en la fila elegida.
3. Cuando aparezca **Video descargado**, encontrarás el archivo en la carpeta **Descargas** de Windows. Si ya tienes un archivo con el mismo nombre, la aplicación añade un número al nuevo.
4. Pulsa **Nuevo video** para pegar otro enlace. Para salir, cierra la ventana. La aplicación detiene su servidor y las descargas activas.

Puedes crear un acceso directo al `.exe` en el escritorio para abrirlo con un doble clic. Para actualizar, extrae la nueva versión en una carpeta aparte y abre su ejecutable. Los videos que guardaste siguen en **Descargas**.

Si falla la preparación inicial, comprueba que `node --version` y `npm.cmd --version` funcionen en una terminal nueva. Ejecuta `scripts\preparar.bat` desde Símbolo del sistema para ver el detalle de la instalación y vuelve a abrir el ejecutable.

## Compilar desde el código fuente

En el repositorio, usa Node.js 24 LTS. Para generar el ejecutable de Windows x64, ejecuta `.\desktop\build.ps1` en PowerShell. Para generar el ZIP de distribución con el frontend compilado, ejecuta `.\desktop\package.ps1`. El resultado queda en `dist`.

### Modo web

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

El iniciador opcional `scripts\Compartir_SharkDownloader.bat` usa cloudflared para compartir el modo web con una contraseña. La consola muestra el enlace y se puede cerrar con `Ctrl+C`. Las descargas de quienes usen el enlace salen desde tu computadora y tu conexión. [Instalar cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)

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
