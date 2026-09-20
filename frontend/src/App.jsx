import { useState } from 'react';
import sharkLogo from './assets/Tiburon.svg';
import './index.css';

function App() {
  const [url, setUrl] = useState('');
  const [videoInfo, setVideoInfo] = useState(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [error, setError] = useState(null);
  const [downloadingFormatId, setDownloadingFormatId] = useState(null);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadStatus, setDownloadStatus] = useState('');
  const [showPreview, setShowPreview] = useState(false);

  const handleSearch = async (e) => {
    e.preventDefault();
    if (!url.trim()) return;

    setLoadingInfo(true);
    setError(null);
    setVideoInfo(null);
    setShowPreview(false);

    try {
      const response = await fetch(`/api/info?url=${encodeURIComponent(url)}`);
      if (!response.ok) {
        throw new Error('No se pudo obtener la información del video.');
      }
      const data = await response.json();
      setVideoInfo(data);
    } catch (err) {
      setError(err.message || 'Error al conectar con el servidor.');
    } finally {
      setLoadingInfo(false);
    }
  };

  const handleDownload = async (formatId) => {
    try {
      setDownloadingFormatId(formatId);
      setDownloadProgress(0);
      setDownloadStatus('pending');
      
      const res = await fetch(`/api/download?url=${encodeURIComponent(url)}&format=${encodeURIComponent(formatId)}&title=${encodeURIComponent(videoInfo.title)}`);
      if (!res.ok) throw new Error("Fallo al iniciar descarga");
      
      const data = await res.json();
      const jobId = data.jobId;
      
      const checkInterval = setInterval(async () => {
        try {
          const statusRes = await fetch(`/api/status/${jobId}`);
          if (!statusRes.ok) throw new Error("Error comprobando estado");
          
          const statusData = await statusRes.json();
          setDownloadStatus(statusData.status);
          setDownloadProgress(statusData.progress);
          
          if (statusData.status === 'completed') {
            clearInterval(checkInterval);
            setDownloadingFormatId(null);
            
            // Forzar descarga nativa
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = `/api/file/${jobId}`;
            a.download = ''; 
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            
          } else if (statusData.status === 'error') {
            clearInterval(checkInterval);
            setDownloadingFormatId(null);
            alert("Error en el servidor al descargar: " + (statusData.error || "Desconocido"));
          }
        } catch (e) {
            console.error(e);
            clearInterval(checkInterval);
            setDownloadingFormatId(null);
            alert("Perdimos la conexión con el servidor mientras se descargaba.");
        }
      }, 2000); // Polling cada 2 segundos

    } catch (err) {
      console.error("Error al iniciar la descarga:", err);
      alert("Hubo un error al iniciar la descarga.");
      setDownloadingFormatId(null);
    }
  };

  const formatSize = (bytes) => {
    if (!bytes) return 'Desconocido';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  };

  return (
    <>
      <div className="accent-footer" />
      
      <div className="app-container">
        {/* Shark Hero — uses the imported Tiburon.svg */}
        <div className="shark-hero">
          <img src={sharkLogo} alt="Shark Downloader" className="shark-icon" />
        </div>

        <div className="title-container">
          <h1 className="title">Shark Downloader</h1>
          <p className="subtitle">Velocidad y precisión en cada descarga</p>
        </div>

        <div className="glass-card">
          <form onSubmit={handleSearch} className="input-group">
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
                  <div className="spinner"></div>
                  Analizando
                </>
              ) : (
                <>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8"/>
                    <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                  </svg>
                  Analizar
                </>
              )}
            </button>
          </form>

          {error && <div className="error-msg" id="error-message">{error}</div>}

          {loadingInfo && (
            <div className="loading-container">
              <div className="shark-loading">
                <img src={sharkLogo} alt="Buscando..." className="shark-loading-icon" />
              </div>
              <p className="loading-text">
                Rastreando el video en las profundidades
                <span className="loading-dots">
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
                {showPreview ? (
                  <video 
                    className="thumbnail" 
                    src={`/api/stream?url=${encodeURIComponent(url)}`} 
                    controls 
                    autoPlay 
                    style={{objectFit: 'contain', backgroundColor: '#060d17'}}
                  />
                ) : (
                  <>
                    <img src={videoInfo.thumbnail} alt={videoInfo.title} className="thumbnail" />
                    <div className="preview-overlay">
                      <button className="btn preview-btn" id="preview-btn" onClick={() => setShowPreview(true)}>
                        ▶ Vista Previa
                      </button>
                    </div>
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
                    {videoInfo.formats.map((format, idx) => (
                      <div className="format-item" key={idx}>
                        <div className="format-info">
                          <span className="format-res">{format.resolution}</span>
                          <span className="format-ext">{format.ext ? format.ext.toUpperCase() : 'MP4'}</span>
                          <span className="format-size">{formatSize(format.filesize)}</span>
                        </div>
                        <button 
                          className="btn btn-download-small"
                          id={`download-btn-${idx}`}
                          onClick={() => handleDownload(format.format_id)}
                          disabled={downloadingFormatId !== null}
                        >
                          {downloadingFormatId === format.format_id ? (
                            <>
                              <div className="spinner small-spinner"></div>
                              {downloadStatus === 'pending' ? 'En cola...' : 
                               downloadStatus === 'merging' ? 'Uniendo...' : 
                               `${Math.round(downloadProgress)}%`}
                            </>
                          ) : (
                            <>
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <path d="M12 3V16M12 16L16 11.625M12 16L8 11.625" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                                <path d="M15 21H9C6.17157 21 4.75736 21 3.87868 20.1213C3 19.2426 3 17.8284 3 15M21 15C21 17.8284 21 19.2426 20.1213 20.1213C19.8215 20.4211 19.4594 20.6186 19 20.7487" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                              </svg>
                              Descargar
                            </>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default App;
