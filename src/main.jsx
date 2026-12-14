import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { BrowserRouter, HashRouter } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { initializeAPI } from './utils/apiClient'
import { isElectronApp } from './utils/electronConfig'

// Initialize API only after Electron confirms its local backend is healthy.
;(async () => {
  try {
    await initializeAPI();
  } catch (error) {
    console.error('[Renderer] Failed to initialize API:', error);
    if (isElectronApp()) {
      createRoot(document.getElementById('root')).render(
        <main style={{ padding: 32, fontFamily: 'sans-serif' }}>
          <h1>InboxGuaranteed backend is unavailable</h1>
          <p>{error.message}</p>
          <p>Close and reopen the application after confirming the local backend can start.</p>
        </main>,
      );
      return;
    }
  }

  const Router = isElectronApp() ? HashRouter : BrowserRouter;

  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <Router>
        <App />
        <Toaster 
          position="top-right"
          toastOptions={{
            duration: 4000,
            style: {
              background: '#363636',
              color: '#fff',
            },
          }}
        />
      </Router>
    </StrictMode>,
  )
})()
