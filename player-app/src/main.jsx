import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';

if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (event) => {
    console.warn('[App Unhandled Rejection]', event?.reason?.message || event?.reason);
    event.preventDefault();
  });
  window.addEventListener('error', (event) => {
    console.error('[App Error]', event?.error?.message || event?.message);
  });
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
