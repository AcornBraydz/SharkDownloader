import { useCallback, useEffect, useRef, useState } from 'react';
import sharkLogo from './assets/Tiburon.svg';

const POLL_INTERVAL_MS = 1500;
const FINAL_STATES = ['completed', 'saved', 'error', 'canceled'];
const desktop = window.chrome?.webview;

/** Llama al API y convierte las respuestas de error en mensajes legibles. */
async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new Error('No se pudo conectar con el servidor. ¿Sigue abierta la ventana de SharkDownloader?');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const err = new Error(body?.error || `Error del servidor (${response.status}).`);
    err.code = body?.code;
    throw err;
  }
  return response;
}

async function api(path, options) {
  const response = await request(path, options);
  return response.status === 204 ? null : response.json();
}

async function analyze(target, signal, onResult) {
  const path = `/api/info?url=${encodeURIComponent(target)}`;
  const response = await request(`${path}&progressive=1`, { signal });
  if (!(response.headers.get('content-type') || '').includes('application/x-ndjson')) {
    onResult(await response.json());
    return;
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const result = JSON.parse(line);
        onResult(result);
        complete = result.pending === false;
      }
    }
    if (!complete) throw new Error('Se interrumpió el análisis del video.');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function saveFile(jobId) {
  if (desktop) {
    desktop.postMessage(jobId);
    return;
  }
  const link = document.createElement('a');
  link.href = `/api/jobs/${jobId}/file`;
  link.download = '';
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function equivalentFormat(formats, selected) {
  const candidates = formats.filter(format => format.note === selected.note &&
    (selected.resolution ? format.resolution === selected.resolution : format.height === selected.height));
  return candidates.find(format => format.id === selected.id) || (selected.height ? candidates[0] : undefined);
}

function formatSize(bytes, approx) {
  if (!bytes) return 'Tamaño desconocido';
  const mb = bytes / 1024 / 1024;
  const text = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  return approx ? `~${text}` : text;
}

function statusText(job, showPercentage = true) {
  if (!job) return '';
  switch (job.status) {
    case 'pending':
      return job.queuePosition > 1 ? `En cola (posición ${job.queuePosition})` : 'En cola...';
    case 'downloading':
      return job.progressKnown && showPercentage ? `Descargando ${Math.round(job.progress)}%` : 'Descargando';
    case 'merging':
      return 'Uniendo video y audio...';
    case 'retrying':
      return 'Reintentando descarga…';
    case 'verifying':
      return 'Verificando resolución…';
    case 'saving':
      return 'Guardando en Descargas…';
    case 'completed':
      if (!job.verification) return '';
      return job.verification.actual
        ? `El archivo mide ${job.verification.actual}. Elegiste ${job.verification.expected}.`
        : `No se pudo verificar la resolución del archivo (${job.verification.expected}).`;
    case 'canceled':
      return 'Descarga cancelada.';
    case 'error':
      return job.error?.message || 'La descarga falló.';
    default:
      return '';
  }
}

function TransferProgress({ label, status, value }) {
  const fraction = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
  const percentage = fraction === null ? undefined : Math.round(fraction);

  return (
    <div className="transfer-progress">
      <div className="transfer-caption">
        <span role="status">{status}</span>
        {percentage !== undefined && (
          <span className="transfer-percent" aria-hidden="true">{percentage}<span>%</span></span>
        )}
      </div>
      <div
        className={`transfer-track${percentage === undefined ? ' transfer-track-pending' : ''}`}
        role="progressbar"
        aria-label={`Progreso de descarga de ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percentage}
        aria-valuetext={percentage === undefined ? status : `${percentage}%`}
      >
        <span className="transfer-fill" style={fraction === null ? undefined : { transform: `scaleX(${fraction / 100})` }} />
      </div>
    </div>
  );
}

function App() {
  const [videoInfo, setVideoInfo] = useState(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [error, setError] = useState(null);
  const [job, setJob] = useState(null); // { id, infoId, formatId, title, status, progress, ... }
  const [creatingJob, setCreatingJob] = useState(null);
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
  const input = useRef(null);
  const newVideoButton = useRef(null);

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

  useEffect(() => {
    if (!desktop) return;
    const receiveSaveResult = ({ data }) => {
      if (typeof data !== 'string') return;
      const [result, id] = data.split(':');
      setJob(previous => {
        if (previous?.id !== id || previous.status !== 'saving') return previous;
        if (result === 'saved') return { ...previous, status: 'saved' };
        if (result === 'save-error') return { ...previous, status: 'error',
          error: { message: 'No se pudo guardar el video en Descargas. Reintenta la descarga.' } };
        return previous;
      });
    };
    desktop.addEventListener('message', receiveSaveResult);
    return () => desktop.removeEventListener('message', receiveSaveResult);
  }, []);

  const isJobActive = job && !FINAL_STATES.includes(job.status);

  const handleSearch = async (e) => {
    e.preventDefault();
    const target = new FormData(e.currentTarget).get('videoUrl').trim();
    if (!target || job?.status === 'saving') return;
    if (job?.status === 'saved') setJob(null);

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
      await analyze(target, controller.signal, data => {
        if (infoRequest.current !== controller) return;
        if (data.infoId) {
          analyzedInfoId.current = data.infoId;
          setVideoInfo({ ...data, target });
        } else {
          setVideoInfo(previous => previous && { ...previous, pending: false, incomplete: true });
        }
      });
    } catch (err) {
      if (infoRequest.current === controller && !controller.signal.aborted) {
        if (analyzedInfoId.current) setVideoInfo(previous => ({ ...previous, pending: false, incomplete: true }));
        else setError(err.message);
      }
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
        const autoSave = status.status === 'completed' && !status.verification;
        setJob((prev) => (prev && prev.id === jobId
          ? { ...prev, ...status, status: autoSave && desktop ? 'saving' : status.status }
          : prev));

        if (status.status === 'completed') {
          stopPolling();
          if (autoSave) saveFile(jobId);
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
            ? { ...prev, status: 'error', error: { code: err.code, message: err.message } }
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

  const handleDownload = async (format, entry = videoInfo, refresh = false) => {
    if (!entry || isJobActive || createRequest.current) return;
    cancelRequest.current?.abort();
    cancelRequest.current = null;
    setCancellation(null);
    setPollError(null);
    const controller = new AbortController();
    createRequest.current = controller;
    setCreatingJob({ target: entry.target, formatId: format.id });
    let { infoId } = entry;
    const { target, title } = entry;
    let selected = format;
    const create = () => api('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ infoId, formatId: selected.id }),
    });
    const refreshAnalysis = async () => {
      const fresh = await api(`/api/info?url=${encodeURIComponent(target)}`, { signal: controller.signal });
      if (analyzedInfoId.current === infoId && !infoRequest.current) {
        analyzedInfoId.current = fresh.infoId;
        setVideoInfo({ ...fresh, target });
      }
      infoId = fresh.infoId;
      selected = equivalentFormat(fresh.formats, format);
      if (!selected) {
        throw Object.assign(new Error('Esta calidad ya no está disponible. Elige otra de la lista.'), {
          code: 'FORMAT_UNAVAILABLE',
        });
      }
    };
    try {
      if (refresh) await refreshAnalysis();
      const created = await create().catch(async err => {
        if (refresh || !['INFO_EXPIRED', 'INVALID_FORMAT'].includes(err.code)) throw err;
        await refreshAnalysis();
        return create();
      });
      setJob({ ...created, infoId, target, title, format: selected });
      pollJob(created.id);
    } catch (err) {
      if (controller.signal.aborted) return;
      setJob({ id: null, infoId, target, title, format: selected || format,
        status: 'error', error: { code: err.code, message: err.message } });
    } finally {
      if (createRequest.current === controller) {
        createRequest.current = null;
        if (!controller.signal.aborted) setCreatingJob(null);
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

  const handleNewVideo = () => {
    infoRequest.current?.abort();
    infoRequest.current = null;
    analyzedInfoId.current = null;
    setLoadingInfo(false);
    setVideoInfo(null);
    setError(null);
    setJob(null);
    setShowPreview(false);
    setPreviewFailed(false);
    setThumbFailed(false);
    input.current.value = '';
    input.current.focus();
  };

  const saved = job?.status === 'saved';
  const saving = job?.status === 'saving';
  useEffect(() => {
    if (saved) newVideoButton.current?.focus();
  }, [saved]);

  const jobForThisVideo = job && videoInfo && job.target === videoInfo.target;
  const needsReview = job?.status === 'completed' && Boolean(job.verification);
  const jobHasError = job?.status === 'error';
  const showJob = isJobActive || needsReview || jobHasError || job?.status === 'canceled';
  const formats = videoInfo?.formats || [];
  const shownJobFormat = jobForThisVideo && showJob &&
    (formats.find(format => format.id === job.format.id) || equivalentFormat(formats, job.format));
  const visibleFormats = jobForThisVideo && showJob && !shownJobFormat
    ? [...formats, job.format].sort((a, b) => (b.height || 0) - (a.height || 0))
    : formats;
  const retryStatus = pollError && job?.id && isJobActive && (
    <button type="button" className="btn btn-cancel" onClick={() => pollJob(job.id)}>Consultar estado</button>
  );
  const currentCancellation = isJobActive && cancellation?.id === job.id ? cancellation : null;
  const jobStatusError = currentCancellation?.error || pollError;
  const jobStatus = jobStatusError || statusText(job);
  const cancelButton = isJobActive && !saving && job.id && (
    <button type="button" className="btn btn-cancel" onClick={handleCancel} disabled={currentCancellation?.pending}>
      {currentCancellation?.pending ? 'Cancelando…' : 'Cancelar'}
    </button>
  );
  const retryButton = (jobHasError || needsReview) && (
    <button type="button" className="btn btn-download-small" disabled={Boolean(creatingJob)}
      onClick={() => handleDownload(job.format, job, needsReview || job.error?.code === 'FORMAT_UNAVAILABLE')}>
      {creatingJob ? 'Preparando…' : 'Reintentar'}
    </button>
  );
  const reviewSave = needsReview && (
    <button type="button" className="btn btn-review-save" onClick={() => {
      saveFile(job.id);
      setJob(previous => ({ ...previous, verification: null, status: desktop ? 'saving' : 'completed' }));
    }}>
      Guardar de todos modos
    </button>
  );

  return (
    <main className="app-container">
      <header className="title-container">
        <img src={sharkLogo} alt="" className="shark-icon" width="180" height="120" />
        <h1 className="title">Shark Downloader</h1>
        <p className="subtitle">Descarga videos en la calidad que elijas.</p>
      </header>

      <div className="workspace-panel">
        <form onSubmit={handleSearch} className="input-group">
          <label htmlFor="url-input">URL del video</label>
          <input
            type="url"
            id="url-input"
            ref={input}
            name="videoUrl"
            className="url-input"
            placeholder="https://…"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck="false"
            required
          />
          <button type="submit" id="search-btn" className="btn" disabled={loadingInfo || saving}>
            {loadingInfo ? (
              <>
                <span className="spinner" aria-hidden="true" />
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
        {loadingInfo && !videoInfo && <span className="visually-hidden" role="status">Analizando enlace</span>}

        {error && <div className="error-msg" role="alert">{error}</div>}

        {saved && (
          <div className="download-complete">
            <div className="download-complete-status" role="status">
              <span className="download-complete-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m5 12 4 4L19 6" />
                </svg>
              </span>
              <div>
                <strong>Video descargado</strong>
                <span>Guardado en la carpeta Descargas.</span>
              </div>
            </div>
            <button type="button" className="btn" ref={newVideoButton} onClick={handleNewVideo}>Nuevo video</button>
          </div>
        )}

        {!jobForThisVideo && (isJobActive || needsReview || jobHasError) && (
          <div className="notice">
            <span role="status">«{job.title}» · {jobStatus}</span>
            {retryStatus}
            {cancelButton}
            {retryButton}
            {reviewSave}
          </div>
        )}

        {videoInfo && !saved && (
          <div className="video-info-card" id="video-info">
            <section className="video-summary" aria-labelledby="video-title">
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
                        alt=""
                        className="thumbnail"
                        decoding="async"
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
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                            <path d="m9 5 11 7-11 7z" />
                          </svg>
                          Vista previa
                        </button>
                      </div>
                    )}
                    {previewFailed && (
                      <div className="preview-unavailable">No se pudo reproducir la vista previa.</div>
                    )}
                  </>
                )}
              </div>

              <h2 className="video-title" id="video-title">
                {videoInfo.title}
              </h2>
            </section>

            <section className="formats-container" aria-labelledby="formats-title">
              <h2 className="formats-title" id="formats-title">Opciones de descarga</h2>
              {videoInfo.pending && <p className="formats-feedback" role="status">Buscando más calidades…</p>}
              {videoInfo.incomplete && <p className="formats-feedback" role="status">Mostrando las calidades que se pudieron comprobar.</p>}
              <div className="formats-list">
                {visibleFormats.map((format) => {
                  const isThis = jobForThisVideo && showJob && format.id === (shownJobFormat || job.format).id;
                  const starting = creatingJob?.target === videoInfo.target && creatingJob.formatId === format.id;
                  const busy = starting || (isThis && isJobActive);
                  const needsAction = isThis && (jobHasError || needsReview);
                  const progress = !starting && job?.progressKnown &&
                    ['downloading', 'merging', 'verifying'].includes(job.status) ? job.progress : undefined;
                  return (
                    <div className={`format-item${busy ? ' format-item-active' : ''}`} key={format.id}>
                      <div className="format-info">
                        <span className="format-res">
                          {format.label.replace(` · ${format.resolution}`, '')}
                          {format.resolution && <small className="format-note">{format.resolution} px</small>}
                          {format.note && <small className="format-note">{format.note}</small>}
                        </span>
                        <span className="format-meta">
                          <span className="format-ext">{(format.ext || 'mp4').toUpperCase()}</span>
                          <span className="format-size">{formatSize(format.filesize, format.filesizeApprox)}</span>
                        </span>
                      </div>
                      {busy ? (
                        <>
                          {!starting && cancelButton && <div className="format-actions">{cancelButton}</div>}
                          {jobStatusError && !starting ? (
                            <div className="format-feedback format-feedback-error">
                              <span role="status">{jobStatusError}</span>
                              {retryStatus}
                            </div>
                          ) : (
                            <TransferProgress
                              label={format.label}
                              status={starting ? 'Preparando descarga…' : statusText(job, false)}
                              value={progress}
                            />
                          )}
                        </>
                      ) : needsAction ? (
                        <div className="format-feedback">
                          <span className={jobHasError ? 'format-feedback-error' : undefined} role="status">{jobStatus}</span>
                          <div className="feedback-actions">{retryButton}{reviewSave}</div>
                        </div>
                      ) : (
                        <>
                          <div className="format-actions">
                            <button
                              type="button"
                              className="btn btn-download-small"
                              onClick={() => handleDownload(format)}
                              disabled={Boolean(creatingJob || isJobActive)}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                <path d="M12 3V16M12 16L16 11.625M12 16L8 11.625" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                <path d="M15 21H9C6.17157 21 4.75736 21 3.87868 20.1213C3 19.2426 3 17.8284 3 15M21 15C21 17.8284 21 19.2426 20.1213 20.1213C19.8215 20.4211 19.4594 20.6186 19 20.7487" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                              Descargar
                            </button>
                          </div>
                          {isThis && job.status === 'canceled' && <span className="format-feedback" role="status">{jobStatus}</span>}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </div>
    </main>
  );
}

export default App;
