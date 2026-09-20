const express = require('express');
const cors = require('cors');
const ytDlp = require('yt-dlp-exec');
const fs = require('fs');
const path = require('path');
const ffmpeg = require('ffmpeg-static');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 3001;

app.set('trust proxy', 1); // Necesario para proxies inversos (Render, Railway, etc.)

const helmet = require('helmet');
app.use(helmet({
    contentSecurityPolicy: false, // Desactivado para no bloquear assets de localtunnel
    crossOriginEmbedderPolicy: false
}));

app.use(cors());

// Limitador de peticiones para proteger la API
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: 100, // Límite de 100 peticiones por IP cada 15 min
    message: { error: 'Demasiadas peticiones. Por favor inténtalo más tarde.' },
    standardHeaders: true,
    legacyHeaders: false,
});
app.use('/api', apiLimiter);

app.use(express.json());

const TEMP_DIR = path.join(__dirname, 'temp_downloads');

function cleanTempDir() {
    if (fs.existsSync(TEMP_DIR)) {
        const files = fs.readdirSync(TEMP_DIR);
        for (const file of files) {
            try {
                fs.unlinkSync(path.join(TEMP_DIR, file));
            } catch (err) {}
        }
    }
}

if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR);
} else {
    // Clean directory on startup just in case previous session crashed or was hard-killed
    cleanTempDir();
}

// Handle exit to clean up when closing the terminal
function handleExit() {
    console.log('\n[SharkDownloader] Limpiando descargas temporales al cerrar el servidor...');
    cleanTempDir();
    process.exit(0);
}

process.on('SIGINT', handleExit);
process.on('SIGTERM', handleExit);
process.on('SIGHUP', handleExit);

// Job management and concurrency control
const jobs = {}; // Guardará el estado de cada descarga
const MAX_CONCURRENT_DOWNLOADS = 3; // Límite para no saturar el servidor
let activeDownloads = 0;
const downloadQueue = [];

// Cronjob: Limpiar temp_downloads y jobs viejos cada hora para evitar discos llenos
setInterval(() => {
    try {
        const now = Date.now();
        // Limpiar jobs en memoria (mayores a 2 horas)
        for (const [jobId, job] of Object.entries(jobs)) {
            if (now - job.timestamp > 2 * 60 * 60 * 1000) {
                if (job.process && job.process.cancel) job.process.cancel();
                delete jobs[jobId];
            }
        }
        
        // Limpiar archivos huérfanos
        fs.readdir(TEMP_DIR, (err, files) => {
            if (err) return;
            files.forEach(file => {
                const filePath = path.join(TEMP_DIR, file);
                fs.stat(filePath, (err, stats) => {
                    if (err) return;
                    if (now - stats.mtimeMs > 2 * 60 * 60 * 1000) { // 2 horas
                        fs.unlink(filePath, () => {});
                    }
                });
            });
        });
    } catch (e) {
        console.error("Error en la limpieza automática:", e);
    }
}, 60 * 60 * 1000); // 1 hora

// Función para procesar la cola de descargas ordenadamente
function processQueue() {
    if (activeDownloads < MAX_CONCURRENT_DOWNLOADS && downloadQueue.length > 0) {
        const nextTask = downloadQueue.shift();
        activeDownloads++;
        nextTask().finally(() => {
            activeDownloads--;
            processQueue();
        });
    }
}

// Get info about the video
app.get('/api/info', async (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).json({ error: 'URL is required' });

    try {
        let info;
        
        // TikTok: Ejecutar yt-dlp (para portada/metadata) y Downloader (para URLs directas) en paralelo
        if (url.includes('tiktok.com')) {
            const { Downloader } = require('@tobyg74/tiktok-api-dl');
            
            const [tkRes, ytRes] = await Promise.allSettled([
                Downloader(url, { version: 'v2' }),
                ytDlp(url, { dumpJson: true, noWarnings: true, noCallHome: true, noCheckCertificate: true })
            ]);
            
            const tk = tkRes.status === 'fulfilled' ? tkRes.value : null;
            const ytInfo = (ytRes.status === 'fulfilled' && ytRes.value) ? ytRes.value : null;

            if (tk && tk.status === 'success' && tk.result) {
                // Determine the correct video URL depending on the API's return structure
                let videoUrl = '';
                if (typeof tk.result.video === 'string') videoUrl = tk.result.video;
                else if (tk.result.video?.playAddr?.length > 0) videoUrl = tk.result.video.playAddr[0];
                else videoUrl = tk.result.video; // Fallback

                let filesize = 0;
                try {
                    const headRes = await fetch(videoUrl, { method: 'HEAD' });
                    if (headRes.ok) {
                        const contentLength = headRes.headers.get('content-length');
                        if (contentLength) filesize = parseInt(contentLength, 10);
                    }
                } catch (e) {
                    console.error('No se pudo obtener el tamaño de TikTok:', e.message);
                }

                return res.json({
                    title: (ytInfo && ytInfo.title) ? ytInfo.title : (tk.result.desc || 'TikTok Video'),
                    thumbnail: (ytInfo && ytInfo.thumbnail) ? ytInfo.thumbnail : (tk.result.author?.avatar || ''),
                    duration: (ytInfo && ytInfo.duration) ? ytInfo.duration : 0,
                    formats: [{
                        format_id: 'tiktok_direct',
                        resolution: 'FHD (1080p)',
                        ext: 'mp4',
                        filesize: filesize,
                        format_note: 'Sin Marca de Agua',
                        sortHeight: 1080,
                        url: videoUrl
                    }]
                });
            } else {
                throw new Error("Failed to extract TikTok info");
            }
        }

        // tv.fakings.com: Extracción directa de HTML (sitio no soportado nativamente por yt-dlp)
        if (url.includes('tv.fakings.com')) {
            const htmlRes = await fetch(url);
            const html = await htmlRes.text();
            
            // Extraer el enlace mp4 crudo de las etiquetas de video o metadata
            const mp4Match = html.match(/https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*/gi);
            if (mp4Match && mp4Match.length > 0) {
                // Limpiar el enlace (reemplazar \u0026 por & y quitar \ del final)
                const videoUrl = mp4Match[0].replace(/\\u0026/g, '&').replace(/\\+$/, '');
                
                const titleMatch = url.match(/\/video\/([^/]+)$/);
                const extractedTitle = titleMatch ? titleMatch[1].replace(/-/g, ' ') : 'Video Fakings';
                
                // Extraer miniatura (Fakings suele usar almacen-faknetworks para las portadas)
                const jpgMatch = html.match(/https?:\/\/[^\s"'<>]+\/videos\/portada_[^\s"'<>]+\.jpg/gi);
                const thumbnail = (jpgMatch && jpgMatch.length > 0) ? jpgMatch[0] : '';
                
                let filesize = 0;
                try {
                    // S3 a veces bloquea HEAD requests, así que usamos un GET de 1 byte
                    const getRes = await fetch(videoUrl, { 
                        method: 'GET',
                        headers: { 'Range': 'bytes=0-1' }
                    });
                    if (getRes.ok || getRes.status === 206) {
                        const contentRange = getRes.headers.get('content-range');
                        if (contentRange) {
                            const totalMatch = contentRange.match(/\/(\d+)$/);
                            if (totalMatch) filesize = parseInt(totalMatch[1], 10);
                        } else {
                            const contentLength = getRes.headers.get('content-length');
                            if (contentLength) filesize = parseInt(contentLength, 10);
                        }
                    }
                } catch (e) {
                    console.error('No se pudo obtener el tamaño de Fakings:', e.message);
                }

                return res.json({
                    title: extractedTitle,
                    thumbnail: thumbnail, 
                    duration: 0,
                    formats: [{
                        format_id: 'fakings_direct',
                        resolution: 'Calidad Original',
                        ext: 'mp4',
                        filesize: filesize,
                        format_note: 'Extracción directa',
                        sortHeight: 720,
                        url: videoUrl
                    }]
                });
            } else {
                throw new Error("No se pudo extraer el video MP4 de la página de Fakings.");
            }
        }

        // For other platforms (Kick, YouTube, etc)
        info = await ytDlp(url, {
            dumpJson: true,
            noWarnings: true,
            noCallHome: true,
            noCheckCertificate: true,
            noPlaylist: true,
            youtubeSkipDashManifest: true,
        });
        
        // Fallback for Twitch thumbnails
        if (!info.thumbnail && url.includes('twitch.tv')) {
            const manifestUrl = info.url || (info.formats && info.formats.length > 0 ? info.formats[info.formats.length - 1].url : '');
            if (manifestUrl) {
                const cloudfrontMatch = manifestUrl.match(/https:\/\/([^.]+)\.cloudfront\.net\/([^/]+)\//);
                if (cloudfrontMatch) {
                    info.thumbnail = `https://static-cdn.jtvnw.net/cf_vods/${cloudfrontMatch[1]}/${cloudfrontMatch[2]}/thumb/thumb0-640x360.jpg`;
                } else {
                    const jtvnwMatch = manifestUrl.match(/https:\/\/([a-zA-Z0-9_-]+)\.jtvnw\.net\/([^/]+)\//);
                    if (jtvnwMatch) {
                        info.thumbnail = `https://static-cdn.jtvnw.net/cf_vods/${jtvnwMatch[1]}/${jtvnwMatch[2]}/thumb/thumb0-640x360.jpg`;
                    }
                }
            }
        }
        
        // Safe parsing for single format responses (like Kick or TikTok when yt-dlp succeeds)
        const formatList = info.formats && info.formats.length > 0 ? info.formats : [info];

        // Find the best audio size to estimate total size for video-only formats
        const bestAudio = formatList.slice().reverse().find(f => f.acodec !== 'none' && f.vcodec === 'none');
        const audioSize = bestAudio ? (bestAudio.filesize || bestAudio.filesize_approx || 0) : 0;

        // Filter formats to get those with video
        const formats = formatList
            .filter(f => (f.vcodec !== 'none' || !f.vcodec) && f.ext !== 'mhtml')
            .map(f => {
                const needsMerge = f.acodec === 'none';
                
                // 1. Deducir la altura (sortHeight)
                let sortHeight = f.height || 0;
                let originalRes = (f.resolution || '').toLowerCase();

                if (!sortHeight && originalRes.includes('x')) {
                    const parts = originalRes.split('x');
                    sortHeight = Math.max(parseInt(parts[0]), parseInt(parts[1])); // Tomar el lado más largo (ej. 1920 en 1080x1920)
                } else if (!sortHeight && originalRes.includes('p')) {
                    sortHeight = parseInt(originalRes.replace('p', ''));
                }
                
                // Sistema de rescate si sortHeight sigue siendo 0
                if (!sortHeight) {
                    const searchStr = `${f.format_note || ''} ${f.format_id || ''} ${f.url || ''}`.toLowerCase();
                    const exactMatch = searchStr.match(/(?:^|[^a-z0-9])(\d{3,4})p(?:[^a-z0-9]|$)/) || 
                                       searchStr.match(/(?:-|_|x)(\d{3,4})p?(?:-|_|\.|$)/);

                    if (exactMatch && parseInt(exactMatch[1]) >= 144 && parseInt(exactMatch[1]) <= 4320) {
                        sortHeight = parseInt(exactMatch[1]);
                    } else if (searchStr.includes('4k') || searchStr.includes('2160p') || searchStr.includes('uhd')) {
                        sortHeight = 2160;
                    } else if (searchStr.includes('1080p') || searchStr.match(/\bhd\b/)) {
                        sortHeight = 1080;
                    } else if (searchStr.includes('720p') || searchStr.includes('high')) {
                        sortHeight = 720;
                    } else if (searchStr.includes('480p') || searchStr.includes('sd')) {
                        sortHeight = 480;
                    } else if (searchStr.includes('360p') || searchStr.includes('low')) {
                        sortHeight = 360;
                    } else {
                        const idMatch = (f.format_id || '').toLowerCase().match(/(\d{3,4})/);
                        if (idMatch && parseInt(idMatch[1]) >= 144 && parseInt(idMatch[1]) <= 4320) {
                            sortHeight = parseInt(idMatch[1]);
                        } else {
                            sortHeight = 720; // Default fallback estético
                        }
                    }
                }
                
                // Formatear la resolución de forma inteligente (para lidiar con videos ultra anchos que tienen alturas raras)
                let qualityLabel = '';
                const refWidth = f.width || (sortHeight * (16/9)); // Si no hay width, asume 16:9

                if (refWidth >= 3800 || sortHeight >= 2000) qualityLabel = 'Ultra HD (4K)';
                else if (refWidth >= 2500 || sortHeight >= 1300) qualityLabel = 'Quad HD (2K)';
                else if (refWidth >= 1900 || sortHeight >= 850) qualityLabel = 'FHD (1080p)';
                else if (refWidth >= 1200 || sortHeight >= 550) qualityLabel = 'HD (720p)';
                else if (refWidth >= 800 || sortHeight >= 350) qualityLabel = 'SD (480p)';
                else qualityLabel = 'SD (Baja Calidad)';

                let finalResolution = `${qualityLabel} [${sortHeight}p]`;
                // Para que se vea aún más limpio si el número coincide perfectamente con el estándar:
                if (sortHeight === 2160) finalResolution = 'Ultra HD (4K)';
                else if (sortHeight === 1440) finalResolution = 'Quad HD (1440p)';
                else if (sortHeight === 1080) finalResolution = 'FHD (1080p)';
                else if (sortHeight === 720) finalResolution = 'HD (720p)';
                else if (sortHeight === 480) finalResolution = 'SD (480p)';

                // 2. Calcular el tamaño del video asegurándonos de que nunca sea 0
                let videoSize = f.filesize || f.filesize_approx || 0;
                
                if (!videoSize && info.duration) {
                    let bitrateKbps = f.tbr || f.vbr;
                    if (!bitrateKbps) {
                        if (sortHeight >= 2160) bitrateKbps = 13000;
                        else if (sortHeight >= 1440) bitrateKbps = 6000;
                        else if (sortHeight >= 1080) bitrateKbps = 3000;
                        else if (sortHeight >= 720) bitrateKbps = 1500;
                        else if (sortHeight >= 480) bitrateKbps = 800;
                        else bitrateKbps = 500;
                    }
                    videoSize = (bitrateKbps * 1024 / 8) * info.duration;
                }

                return {
                    format_id: needsMerge ? `${f.format_id}+bestaudio[ext=m4a]/bestaudio` : f.format_id,
                    resolution: finalResolution,
                    ext: 'mp4',
                    filesize: needsMerge ? (videoSize + audioSize) : videoSize,
                    format_note: f.format_note,
                    sortHeight: sortHeight,
                    url: f.url // Lo necesitamos si vamos a calcular el peso dinámicamente

                };
            });
        
        // Eliminar duplicados y ordenar por calidad
        let uniqueFormats = [];
        const seenResolutions = new Set();
        
        for (const f of formats.sort((a, b) => b.sortHeight - a.sortHeight)) {
            if (!seenResolutions.has(f.sortHeight)) {
                seenResolutions.add(f.sortHeight);
                uniqueFormats.push(f);
            }
        }
        
        // Hacer un HEAD request para obtener los tamaños reales de archivo si quedaron en 0 (ej. Instagram)
        for (let i = 0; i < uniqueFormats.length; i++) {
            if (uniqueFormats[i].filesize === 0 && uniqueFormats[i].url) {
                try {
                    const headRes = await fetch(uniqueFormats[i].url, { method: 'HEAD' });
                    if (headRes.ok) {
                        const contentLength = headRes.headers.get('content-length');
                        if (contentLength) uniqueFormats[i].filesize = parseInt(contentLength, 10);
                    }
                } catch (e) {
                    console.error('No se pudo obtener el tamaño real del video:', e.message);
                }
            }
        }

        res.json({
            title: info.title || 'Video Descargado',
            thumbnail: info.thumbnail || '',
            duration: info.duration || 0,
            formats: uniqueFormats
        });
    } catch (error) {
        console.error('Error fetching info:', error.message);
        res.status(500).json({ error: 'Failed to retrieve video information.' });
    }
});

// Request a download (Starts Job)
app.get('/api/download', (req, res) => {
    const { url, format, title, token } = req.query;
    if (!url) return res.status(400).send('URL is required');

    const jobId = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const tempFilePath = path.join(TEMP_DIR, `video_${jobId}.mp4`);
    
    // Crear el Job en memoria
    jobs[jobId] = {
        id: jobId,
        status: 'pending', // pending, downloading, merging, completed, error
        progress: 0,
        tempFilePath: tempFilePath,
        finalFilePath: tempFilePath, // Podría cambiar si hay un WinError 32
        title: title || 'video_descargado',
        timestamp: Date.now()
    };
    
    // Responder inmediatamente con el jobId (Evita el timeout del navegador)
    res.json({ jobId });

    // Tarea de descarga en segundo plano
    const downloadTask = async () => {
        const job = jobs[jobId];
        job.status = 'downloading';
        
        try {
            // Manejar fallback de TikTok
            if (url.includes('tiktok.com') || format === 'tiktok_direct') {
                const { Downloader } = require('@tobyg74/tiktok-api-dl');
                const tk = await Downloader(url, { version: 'v2' });
                if (tk.status === 'success' && tk.result?.video) {
                    let videoUrl = typeof tk.result.video === 'string' ? tk.result.video : (tk.result.video?.playAddr?.[0] || tk.result.video);
                    const response = await fetch(videoUrl);
                    if (!response.ok) throw new Error(`TikTok CDN error`);
                    const totalBytes = parseInt(response.headers.get('content-length'), 10) || 0;
                    let downloadedBytes = 0;

                    const dest = fs.createWriteStream(job.tempFilePath);
                    const { Readable } = require('stream');
                    const readable = Readable.fromWeb(response.body);

                    readable.on('data', (chunk) => {
                        if (totalBytes) {
                            downloadedBytes += chunk.length;
                            job.progress = (downloadedBytes / totalBytes) * 100;
                            job.status = 'downloading';
                        }
                    });

                    await new Promise((resolve, reject) => {
                        readable.pipe(dest)
                            .on('finish', resolve)
                            .on('error', reject);
                    });
                    job.status = 'completed';
                    job.progress = 100;
                    return;
                } else {
                    throw new Error('TikTok fallback failed');
                }
            }

            // Manejar Fakings
            if (url.includes('tv.fakings.com') || format === 'fakings_direct') {
                const htmlRes = await fetch(url);
                const html = await htmlRes.text();
                const mp4Match = html.match(/https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*/gi);
                if (mp4Match && mp4Match.length > 0) {
                    const videoUrl = mp4Match[0].replace(/\\u0026/g, '&').replace(/\\+$/, '');
                    const response = await fetch(videoUrl);
                    if (!response.ok) throw new Error(`Fakings CDN error`);
                    const totalBytes = parseInt(response.headers.get('content-length'), 10) || 0;
                    let downloadedBytes = 0;

                    const dest = fs.createWriteStream(job.tempFilePath);
                    const { Readable } = require('stream');
                    const readable = Readable.fromWeb(response.body);

                    readable.on('data', (chunk) => {
                        if (totalBytes) {
                            downloadedBytes += chunk.length;
                            job.progress = (downloadedBytes / totalBytes) * 100;
                            job.status = 'downloading';
                        }
                    });

                    await new Promise((resolve, reject) => {
                        readable.pipe(dest)
                            .on('finish', resolve)
                            .on('error', reject);
                    });
                    job.status = 'completed';
                    job.progress = 100;
                    return;
                } else {
                    throw new Error('Fakings video not found');
                }
            }

            // Descarga Normal con yt-dlp
            const ytProcess = ytDlp.exec(url, {
                format: format || 'best',
                output: job.tempFilePath,
                ffmpegLocation: ffmpeg,
                mergeOutputFormat: 'mp4',
                noWarnings: true,
                noPlaylist: true,
                newline: true, // Fuerza a yt-dlp a imprimir progreso línea por línea (vital para Node.js stdout)
            });

            job.process = ytProcess; // Para poder matarlo si expira

            let downloadIndex = 0;
            const isMerging = (format || '').includes('+');

            // Escuchar el progreso a través del stdout para enviar actualizaciones a la UI
            ytProcess.stdout.on('data', (data) => {
                const text = data.toString();
                
                if (text.includes('Destination:')) {
                    downloadIndex++;
                }

                const downloadMatch = text.match(/\[download\]\s+([\d.]+)%/);
                if (downloadMatch) {
                    let rawProgress = parseFloat(downloadMatch[1]);
                    
                    if (isMerging) {
                        if (downloadIndex <= 1) {
                            // Primer archivo (Video, generalmente más pesado) -> 0% a 85%
                            job.progress = rawProgress * 0.85;
                        } else {
                            // Segundo archivo (Audio) -> 85% a 100%
                            job.progress = 85 + (rawProgress * 0.15);
                        }
                    } else {
                        job.progress = rawProgress;
                    }
                    job.status = 'downloading';
                }
                
                if (text.includes('[Merger]') || text.includes('[ExtractAudio]')) {
                    job.status = 'merging';
                    job.progress = 100;
                }
            });

            try {
                await ytProcess; // Esperar a que termine la promesa
            } catch (ytError) {
                const errorMsg = ytError.stderr || ytError.message || '';
                const tempVideoPath = job.tempFilePath.replace(/\.mp4$/, '.temp.mp4');
                
                // Manejar error de Windows (WinError 32) cuando el antivirus bloquea el archivo temporal
                if (errorMsg.includes('WinError 32') && fs.existsSync(tempVideoPath)) {
                    console.warn(`[Job ${jobId}] WinError 32 detectado, rescatando archivo temporal`);
                    try {
                        fs.renameSync(tempVideoPath, job.tempFilePath);
                    } catch (e) {
                        job.finalFilePath = tempVideoPath; // Forzamos enviar el temporal si falló el rename
                    }
                } else {
                    throw ytError;
                }
            }
            
            job.status = 'completed';
            job.progress = 100;

        } catch (error) {
            console.error(`[Job ${jobId}] Error:`, error);
            job.status = 'error';
            job.error = error.message;
        } finally {
            delete job.process; // Limpiamos la referencia para no gastar RAM
        }
    };

    // Añadir a la cola y procesar
    downloadQueue.push(downloadTask);
    processQueue();
});

// Check status of a download job
app.get('/api/status/:jobId', (req, res) => {
    const job = jobs[req.params.jobId];
    if (!job) return res.status(404).json({ error: 'Job not found' });
    
    // Calcular posición en la cola si sigue pendiente
    let queuePos = 0;
    if (job.status === 'pending') {
        const pendingJobs = Object.values(jobs)
            .filter(j => j.status === 'pending')
            .sort((a, b) => a.timestamp - b.timestamp);
        queuePos = pendingJobs.findIndex(j => j.id === job.id) + 1;
    }

    res.json({
        id: job.id,
        status: job.status,
        progress: job.progress,
        queuePosition: queuePos,
        error: job.error
    });
});

// Download the final file
app.get('/api/file/:jobId', (req, res) => {
    const job = jobs[req.params.jobId];
    // Asegurarse de que el token original se reciba opcionalmente si es necesario, 
    // pero aquí ya descargaremos nativamente.
    if (!job || job.status !== 'completed') {
        return res.status(400).send('Archivo no disponible o expirado');
    }
    
    const safeTitle = job.title ? job.title.replace(/[/\\?%*:|"<>]/g, '-') : 'video_descargado';
    const finalFilename = `${safeTitle}.mp4`;
    
    // Enviar el archivo
    res.download(job.finalFilePath, finalFilename, (err) => {
        if (err) {
            console.error(`[Job ${job.id}] Error enviando archivo:`, err);
        }
        // Limpiar una vez que se terminó de enviar al cliente
        if (fs.existsSync(job.finalFilePath)) fs.unlink(job.finalFilePath, () => {});
        const otherTemp = job.tempFilePath.replace(/\.mp4$/, '.temp.mp4');
        if (fs.existsSync(otherTemp)) fs.unlink(otherTemp, () => {});
        delete jobs[job.id]; // Limpiar memoria
    });
});

// Stream the video (Vista Previa)
app.get('/api/stream', async (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).send('URL is required');

    try {
        res.setHeader('Content-Type', 'video/mp4');
        
        // Manejar el stream de fallback para TikTok
        if (url.includes('tiktok.com')) {
            const { Downloader } = require('@tobyg74/tiktok-api-dl');
            const tk = await Downloader(url, { version: 'v2' });
            if (tk.status === 'success' && tk.result?.video) {
                let videoUrl = '';
                if (typeof tk.result.video === 'string') videoUrl = tk.result.video;
                else if (tk.result.video?.playAddr?.length > 0) videoUrl = tk.result.video.playAddr[0];
                else videoUrl = tk.result.video;

                const response = await fetch(videoUrl);
                if (response.ok) {
                    const { Readable } = require('stream');
                    Readable.fromWeb(response.body).pipe(res);
                }
                return;
            }
        }

        // Descargamos la peor calidad (más rápida) directamente a la respuesta para streaming
        const ytProcess = ytDlp.exec(url, {
            format: 'worst[ext=mp4]/worst',
            output: '-', // Imprimir al stdout
            noWarnings: true,
            noPlaylist: true,
        });

        ytProcess.stdout.pipe(res);
        
        req.on('close', () => {
            if (ytProcess && ytProcess.cancel) {
                ytProcess.cancel();
            }
        });

    } catch (error) {
        console.error('Error during streaming:', error);
        if (!res.headersSent) res.status(500).send('Stream failed');
    }
});

// Serve frontend static files
const frontendDistPath = path.join(__dirname, '../frontend/dist');
app.use(express.static(frontendDistPath));

// Catch-all route to serve the React app
app.use((req, res) => {
    res.sendFile(path.join(frontendDistPath, 'index.html'));
});

app.listen(PORT, async () => {
    console.log(`Backend server running on http://localhost:${PORT}`);
    
    // Start localtunnel programmatically
    try {
        const localtunnel = require('localtunnel');
        const tunnel = await localtunnel({ port: PORT });
        
        console.log('\n===================================================');
        console.log('3. Creando el enlace publico para tus amigos...');
        console.log(`Tu link publico es: ${tunnel.url}`);
        console.log('Copia y comparte este link.');
        console.log('===================================================\n');
        
        tunnel.on('close', () => {
            // Tunnel cerrado
        });
    } catch (err) {
        console.log('Error iniciando localtunnel:', err.message);
    }
});
