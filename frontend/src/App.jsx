import { useCallback, useEffect, useRef, useState } from 'react';
import sharkLogo from './assets/Tiburon.svg';
import './index.css';

const POLL_INTERVAL_MS = 1500;
const FINAL_STATES = ['completed', 'error', 'canceled'];

/** Llama al API y convierte las respuestas de error en mensajes legibles. */
async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new Error('No se pudo conectar con el servidor. ¿Sigue abierta la ventana de SharkDownloader?');
  }
  const isJson = (response.headers.get('content-type') || '').includes('application/json');
  const body = isJson ? await response.json() : null;
  if (!response.ok) {
    const err = new Error(body?.error || `Error del servidor (${response.status}).`);
    err.code = body?.code;
    throw err;
  }
  return body;
}

function formatSize(bytes, approx) {
  if (!bytes) return 'Tamaño desconocido';
  const mb = bytes / 1024 / 1024;
  const text = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  return approx ? `~${text}` : text;
}

function statusText(job) {
  if (!job) return '';
  switch (job.status) {
    case 'pending':
      return job.queuePosition > 1 ? `En cola (posición ${job.queuePosition})` : 'En cola...';
    case 'downloading':
      return job.progressKnown ? `Descargando ${Math.round(job.progress)}%` : 'Descargando...';
    case 'merging':
      return 'Uniendo video y audio...';
    case 'completed':
      return 'Archivo listo para guardar.';
    case 'canceled':
      return 'Descarga cancelada.';
    case 'error':
      return job.error?.message || 'La descarga falló.';
    default:
      return '';
  }
}

function App() {
  const [url, setUrl] = useState('');
  const [videoInfo, setVideoInfo] = useState(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [error, setError] = useState(null);
  const [job, setJob] = useState(null); // { id, infoId, formatId, title, status, progress, ... }
  const [creatingJob, setCreatingJob] = useState(false);
  const [pollError, setPollError] = useState(null);
  const [cancellation, setCancellation] = useState(null);
  const [showPreview, setShowPreview] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);

  const pollTimer = useRef(null);
  const pollRequest = useRef(null);
  const infoRequest = useRef(null);
  const analyzedInfoId = useRef(null);
  const createRequest = useRef(null);
  const cancelRequest = useRef(null);

  const stopPolling = useCallback(() => {
    clearTimeout(pollTimer.current);
    pollTimer.current = null;
    pollRequest.current?.abort();
    pollRequest.current = null;
  }, []);

  // Limpiar temporizadores y peticiones al desmontar
  useEffect(() => () => {
    stopPolling();
    infoRequest.current?.abort();
    createRequest.current?.abort();
    cancelRequest.current?.abort();
  }, [stopPolling]);

  const isJobActive = job && !FINAL_STATES.includes(job.status);

  const handleSearch = async (e) => {
    e.preventDefault();
    const target = url.trim();
    if (!target) return;

    infoRequest.current?.abort();
    const controller = new AbortController();
    infoRequest.current = controller;
    analyzedInfoId.current = null;

    setLoadingInfo(true);
    setError(null);
    setVideoInfo(null);
    setShowPreview(false);
    setPreviewFailed(false);
    setThumbFailed(false);

    try {
      const data = await api(`/api/info?url=${encodeURIComponent(target)}`, { signal: controller.signal });
      if (infoRequest.current === controller) {
        analyzedInfoId.current = data.infoId;
        setVideoInfo(data);
      }
    } catch (err) {
      if (infoRequest.current === controller && !controller.signal.aborted) setError(err.message);
    } finally {
      if (infoRequest.current === controller) {
        infoRequest.current = null;
        setLoadingInfo(false);
      }
    }
  };

  const pollJob = useCallback((jobId) => {
    stopPolling();
    setPollError(null);
    const controller = new AbortController();
    pollRequest.current = controller;
    const tick = async () => {
      try {
        const status = await api(`/api/jobs/${jobId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJob((prev) => (prev && prev.id === jobId ? { ...prev, ...status } : prev));

        if (status.status === 'completed') {
          stopPolling();
          const a = document.createElement('a');
          a.href = `/api/jobs/${jobId}/file`;
          a.download = '';
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          a.remove();
          return;
        }
        if (FINAL_STATES.includes(status.status)) {
          stopPolling();
          return;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        stopPolling();
        if (err.code === 'JOB_NOT_FOUND') {
          setJob((prev) => (prev && prev.id === jobId
            ? { ...prev, status: 'error', error: { message: err.message } }
            : prev));
        } else {
          setPollError(err.message);
        }
        return;
      }
      pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
    };
    pollTimer.current = setTimeout(tick, 300);
  }, [stopPolling]);

  const handleDownload = async (format) => {
    if (!videoInfo || isJobActive || createRequest.current) return;
    cancelRequest.current?.abort();
    cancelRequest.current = null;
    setCancellation(null);
    const controller = new AbortController();
    createRequest.current = controller;
    setCreatingJob(true);
    try {
      const created = await api('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ infoId: videoInfo.infoId, formatId: format.id }),
      });
      setJob({ ...created, infoId: videoInfo.infoId, formatId: format.id, title: videoInfo.title });
      pollJob(created.id);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err.code === 'INFO_EXPIRED') {
        if (analyzedInfoId.current === videoInfo.infoId) {
          analyzedInfoId.current = null;
          setVideoInfo(null);
          setError(err.message);
        }
        return;
      }
      setJob({ id: null, infoId: videoInfo.infoId, formatId: format.id, status: 'error', error: { message: err.message } });
    } finally {
      if (createRequest.current === controller) {
        createRequest.current = null;
        if (!controller.signal.aborted) setCreatingJob(false);
      }
    }
  };

  const handleCancel = async () => {
    if (!job?.id || cancelRequest.current || cancellation?.pending) return;
    const { id } = job;
    const controller = new AbortController();
    cancelRequest.current = controller;
    setCancellation({ id, pending: true });
    try {
      await api(`/api/jobs/${id}`, { method: 'DELETE', signal: controller.signal });
      if (!controller.signal.aborted) pollJob(id);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err.code === 'JOB_NOT_FOUND') {
        pollJob(id);
      } else {
        setCancellation({ id, error: 'No se pudo cancelar la descarga. Vuelve a intentarlo.' });
      }
    } finally {
      if (cancelRequest.current === controller) cancelRequest.current = null;
    }
  };

  const jobForThisVideo = job && videoInfo && job.infoId === videoInfo.infoId;
  const fileLink = job?.status === 'completed' && (
    <a className="btn btn-download-small" href={`/api/jobs/${job.id}/file`} download>Guardar archivo</a>
  );
  const retryStatus = pollError && job?.id && isJobActive && (
    <button type="button" className="btn btn-cancel" onClick={() => pollJob(job.id)}>Consultar estado</button>
  );
  const currentCancellation = isJobActive && cancellation?.id === job.id ? cancellation : null;
  const jobStatus = currentCancellation?.error || pollError || statusText(job);
  const cancelButton = isJobActive && job.id && (
    <button type="button" className="btn btn-cancel" onClick={handleCancel} disabled={currentCancellation?.pending}>
      {currentCancellation?.pending ? 'Cancelando…' : 'Cancelar'}
    </button>
  );

  return (
    <>
      <div className="accent-footer" />

      <main className="app-container">
        <div className="shark-hero">
          <img src={sharkLogo} alt="" className="shark-icon" />
        </div>

        <div className="title-container">
          <h1 className="title">Shark Downloader</h1>
          <p className="subtitle">Velocidad y precisión en cada descarga</p>
        </div>

        <div className="glass-card">
          <form onSubmit={handleSearch} className="input-group">
            <label htmlFor="url-input" className="visually-hidden">URL del video</label>
            <input
              type="url"
              id="url-input"
              className="url-input"
              placeholder="Pega la URL del video aquí..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              autoComplete="off"
              required
            />
            <button type="submit" id="search-btn" className="btn" disabled={loadingInfo}>
              {loadingInfo ? (
                <>
                  <div className="spinner" aria-hidden="true"></div>
                  Analizando
                </>
              ) : (
                <>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                  Analizar
                </>
              )}
            </button>
          </form>

          {error && <div className="error-msg" role="alert">{error}</div>}

          {job && !jobForThisVideo && (isJobActive || fileLink) && (
            <div className="notice" role="status">
              <span>«{job.title}» · {jobStatus}</span>
              {retryStatus}
              {fileLink}
              {cancelButton}
            </div>
          )}

          {loadingInfo && (
            <div className="loading-container" role="status">
              <div className="shark-loading">
                <img src={sharkLogo} alt="" className="shark-loading-icon" />
              </div>
              <p className="loading-text">
                Rastreando el video en las profundidades
                <span className="loading-dots" aria-hidden="true">
                  <span></span>
                  <span></span>
                  <span></span>
                </span>
              </p>
            </div>
          )}

          {videoInfo && (
            <div className="video-info-card" id="video-info">
              <div className="thumbnail-container">
                {showPreview && !previewFailed ? (
                  <video
                    className="thumbnail thumbnail-video"
                    src={`/api/preview/${videoInfo.infoId}`}
                    controls
                    autoPlay
                    onError={() => setPreviewFailed(true)}
                  />
                ) : (
                  <>
                    {videoInfo.thumbnail && !thumbFailed ? (
                      <img
                        src={videoInfo.thumbnail}
                        alt={videoInfo.title}
                        className="thumbnail"
                        referrerPolicy="no-referrer"
                        onError={() => setThumbFailed(true)}
                      />
                    ) : (
                      <div className="thumbnail thumbnail-placeholder">
                        <img src={sharkLogo} alt="" />
                      </div>
                    )}
                    {videoInfo.previewAvailable && !previewFailed && (
                      <div className="preview-overlay">
                        <button type="button" className="btn preview-btn" id="preview-btn" onClick={() => setShowPreview(true)}>
                          ▶ Vista previa
                        </button>
                      </div>
                    )}
                    {previewFailed && (
                      <div className="preview-unavailable">No se pudo reproducir la vista previa.</div>
                    )}
                  </>
                )}
              </div>

              <div className="video-details">
                <h2 className="video-title" title={videoInfo.title}>
                  {videoInfo.title}
                </h2>

                <div className="formats-container">
                  <h3 className="formats-title">Opciones de descarga</h3>
                  <div className="formats-list">
                    {videoInfo.formats.map((format) => {
                      const isThis = jobForThisVideo && job.formatId === format.id;
                      const busy = isThis && isJobActive;
                      return (
                        <div className="format-item" key={format.id}>
                          <div className="format-info">
                            <span className="format-res">
                              {format.label}
                              {format.note && <small className="format-note">{format.note}</small>}
                            </span>
                            <span className="format-ext">{(format.ext || 'mp4').toUpperCase()}</span>
                            <span className="format-size">{formatSize(format.filesize, format.filesizeApprox)}</span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-download-small"
                            onClick={() => handleDownload(format)}
                            disabled={creatingJob || Boolean(isJobActive)}
                          >
                            {busy ? (
                              <>
                                <div className="spinner small-spinner" aria-hidden="true"></div>
                                {job.status === 'pending' ? 'En cola' :
                                  job.status === 'merging' ? 'Uniendo' :
                                    job.progressKnown ? `${Math.round(job.progress)}%` : 'Bajando'}
                              </>
                            ) : (
                              <>
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                  <path d="M12 3V16M12 16L16 11.625M12 16L8 11.625" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                  <path d="M15 21H9C6.17157 21 4.75736 21 3.87868 20.1213C3 19.2426 3 17.8284 3 15M21 15C21 17.8284 21 19.2426 20.1213 20.1213C19.8215 20.4211 19.4594 20.6186 19 20.7487" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                                Descargar
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {jobForThisVideo && (
                  <div className={`download-status download-status-${job.status}`} role="status" aria-live="polite">
                    {isJobActive && (
                      <div
                        className={`progress-bar ${job.progressKnown ? '' : 'progress-bar-indeterminate'}`}
                        role="progressbar"
                        aria-label="Progreso de descarga"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={job.progressKnown ? Math.round(job.progress) : undefined}
                      >
                        <div className="progress-bar-fill" style={{ width: job.progressKnown ? `${job.progress}%` : undefined }} />
                      </div>
                    )}
                    <div className="download-status-row">
                      <span>{jobStatus}</span>
                      {retryStatus}
                      {fileLink}
                      {cancelButton}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>
    </>
  );
}

export default App;
