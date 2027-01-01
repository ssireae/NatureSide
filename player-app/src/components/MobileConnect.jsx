import { useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link, Wifi, Camera, Loader, CheckCircle, AlertCircle } from 'lucide-react';
import { setServerUrl } from '../utils/platform';
import { Html5Qrcode } from 'html5-qrcode';

export default function MobileConnect({ onConnected }) {
  const [url, setUrl]             = useState('');
  const [error, setError]         = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [scanSuccess, setScanSuccess] = useState(false);
  const fileInputRef              = useRef(null);

  // Parse a Same Wi-Fi companion URL like http://192.168.1.12:3000/?mobile=1&code=1234
  const parseAndConnect = (rawUrl) => {
    let finalUrl = rawUrl.trim();
    if (!finalUrl.startsWith('http://') && !finalUrl.startsWith('https://')) {
      finalUrl = 'http://' + finalUrl;
    }
    try {
      const parsed = new URL(finalUrl);
      const code = parsed.searchParams.get('code');
      if (code) localStorage.setItem('jam_code', code);
      const serverBaseUrl = `${parsed.protocol}//${parsed.host}`;
      setServerUrl(serverBaseUrl);
      setScanSuccess(true);
      setTimeout(() => onConnected(), 800);
    } catch (err) {
      void err;
      // Fallback: treat whole string as server base URL
      setServerUrl(finalUrl);
      setScanSuccess(true);
      setTimeout(() => onConnected(), 800);
    }
  };

  const handleConnect = () => {
    if (!url.trim()) { setError('Please enter a valid URL'); return; }
    setError('');
    parseAndConnect(url);
  };

  // When user picks/takes a photo from the native camera — decode QR from it
  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsScanning(true);
    setError('');
    try {
      const html5Qrcode = new Html5Qrcode('qr-file-region');
      const decodedText = await html5Qrcode.scanFile(file, false);
      setIsScanning(false);
      parseAndConnect(decodedText);
    } catch (err) {
      setIsScanning(false);
      setError('Could not read QR code from photo. Try again with better lighting or get closer to the screen.');
      console.error('[QR] Scan failed:', err);
    }
    // Reset file input so the user can try again
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div className="jam-web-shell flex-1 flex flex-col items-center justify-center bg-transparent p-6 text-center h-full min-h-[100dvh] overflow-y-auto">
      {/* Hidden QR decoder region - invisible, required by html5-qrcode */}
      <div id="qr-file-region" style={{ display: 'none' }} />

      {/* Hidden native camera file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 300, damping: 24 }}
        className="max-w-sm w-full"
      >
        {/* Icon */}
        <div className="w-20 h-20 bg-gradient-to-br from-emerald-500/20 to-indigo-500/15 rounded-full flex items-center justify-center mx-auto mb-6 border border-emerald-500/25 shadow-[0_0_40px_rgba(34,197,94,0.18)]">
          {scanSuccess ? (
            <CheckCircle className="w-10 h-10 text-emerald-400" aria-hidden="true" />
          ) : (
            <Wifi className="w-10 h-10 text-emerald-400 animate-pulse" aria-hidden="true" />
          )}
        </div>

        <h1 className="font-display text-3xl text-slate-50 mb-2 tracking-wide">
          {scanSuccess ? 'Connected' : 'Join the Jam'}
        </h1>
        <p className="text-slate-400 mb-8 text-sm leading-relaxed">
          {scanSuccess
            ? 'Syncing live with your PC host...'
            : 'Scan the QR code shown on your PC screen, or paste the Same Wi-Fi host link.'}
        </p>

        <AnimatePresence mode="wait">
          {!scanSuccess && (
            <motion.div
              key="form"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="lusion-glass p-5 rounded-[26px] space-y-4"
            >
              {/* QR Scan Button — opens native camera */}
              <button
                type="button"
                onClick={() => {
                  setError('');
                  fileInputRef.current?.click();
                }}
                disabled={isScanning}
                className="w-full py-3.5 bg-gradient-to-r from-[#22c55e] to-emerald-500 hover:from-emerald-400 hover:to-emerald-500 disabled:opacity-60 text-slate-950 rounded-2xl font-bold transition-all active:scale-[0.98] flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-950/50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                {isScanning ? (
                  <>
                    <Loader size={18} className="animate-spin" aria-hidden="true" />
                    Reading QR Code...
                  </>
                ) : (
                  <>
                    <Camera size={18} aria-hidden="true" />
                    Scan PC QR Code
                  </>
                )}
              </button>

              {/* Divider */}
              <div className="relative flex items-center select-none">
                <div className="w-full border-t border-white/10" />
                <span className="absolute left-1/2 -translate-x-1/2 bg-[#121218] px-3 text-[10px] text-slate-400 font-semibold uppercase tracking-widest">
                  or paste link
                </span>
              </div>

              {/* Manual URL input */}
              <div>
                <label htmlFor="host-url-input" className="sr-only">Same Wi-Fi Host URL</label>
                <div className="flex items-center gap-3 bg-black/45 px-4 py-3.5 rounded-xl border border-white/10 focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/20 transition-all">
                  <Link className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                  <input
                    id="host-url-input"
                    type="url"
                    value={url}
                    onChange={(e) => { setUrl(e.target.value); setError(''); }}
                    onKeyDown={(e) => e.key === 'Enter' && handleConnect()}
                    placeholder="http://192.168.1.10:3000/?code=1234"
                    className="bg-transparent border-none outline-none text-slate-100 w-full placeholder-slate-500 text-sm"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck="false"
                  />
                </div>
              </div>

              {/* Error */}
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  role="alert"
                  className="flex items-start gap-2 text-red-300 text-xs text-left bg-red-500/15 px-3 py-2.5 rounded-xl border border-red-500/25"
                >
                  <AlertCircle size={14} className="shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
                  {error}
                </motion.div>
              )}

              {/* Connect button */}
              <button
                type="button"
                onClick={handleConnect}
                className="w-full py-3.5 bg-slate-50 hover:bg-white text-slate-950 rounded-2xl font-bold transition-all active:scale-[0.98] shadow-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                Connect Manually
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
