import { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { createSyncSocket } from '../utils/syncSocket';
import { Wifi, Smartphone, Music2, Copy, Check, Power } from 'lucide-react';
import { isElectron, getServerUrl } from '../utils/platform';

const getUrl = () => {
  return getServerUrl();
};

export default function SyncView() {
  const [isConnected, setIsConnected] = useState(false);
  const [state, setState] = useState({ isPlaying: false, currentTime: 0, duration: 0, songDetails: null, songUrl: null });
  const [copied, setCopied] = useState(false);
  const [syncDelay, setSyncDelay] = useState(150);
  const [serverStatus, setServerStatus] = useState({ isRunning: false, url: '', ip: '', port: 3000 });
  const [togetherConfig, setTogetherConfig] = useState(null);
  const audioRef = useRef(null);
  const socketRef = useRef(null);
  const isRemote = useRef(false);

  useEffect(() => {
    if (isElectron && window.api?.getServerStatus) {
      window.api.getServerStatus().then(setServerStatus);
    }
    if (isElectron && window.api?.onPublicUrlUpdated) {
      const unsubscribe = window.api.onPublicUrlUpdated((url) => {
        setServerStatus(prev => ({ ...prev, url }));
      });
      return unsubscribe;
    }
  }, []);

  useEffect(() => {
    if (isElectron && window.api?.getTogetherConfig) {
      window.api.getTogetherConfig().then(setTogetherConfig);
    }
  }, []);

  const handleToggleServer = async () => {
    if (isElectron && window.api?.toggleServer) {
      await window.api.toggleServer();
      const status = await window.api.getServerStatus();
      setServerStatus(status);
    }
  };

  const safePlay = () => {
    const p = audioRef.current?.play();
    if (p) p.catch(e => console.log('Autoplay blocked:', e));
  };

  useEffect(() => {
    const serverUrl = getUrl();
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code') || '';

    const { socket, dispose } = createSyncSocket(serverUrl, {
        query: { code }
    });
    socketRef.current = socket;

    socket.on('connect', () => setIsConnected(true));
    socket.on('disconnect', () => setIsConnected(false));

    const applyState = (s, forceSync = false) => {
      if (!audioRef.current || !s.songUrl || isElectron) return;
      
      // Check if song changed
      if (audioRef.current.src !== s.songUrl) {
        audioRef.current.src = s.songUrl;
        audioRef.current.load(); // Force reload for quality/streaming
      }

      // Intuitive math: syncDelay is added to current time
      // If phone is ahead, user should use NEGATIVE delay to pull it back
      let targetTime = s.currentTime + (syncDelay / 1000);
      
      // Only seek if we are off by more than 500ms to prevent stuttering
      const drift = Math.abs(audioRef.current.currentTime - targetTime);
      if (drift > 0.5 || forceSync) {
        isRemote.current = true;
        audioRef.current.currentTime = Math.max(0, targetTime);
        setTimeout(() => { isRemote.current = false; }, 200);
      }

      if (s.isPlaying) safePlay();
      else audioRef.current.pause();

      setState(prev => ({ ...prev, ...s, songDetails: s.songDetails }));
    };

    socket.on('sync_state', applyState);
    socket.on('play', (s) => applyState(s));
    socket.on('pause', (s) => {
      if (!audioRef.current || isElectron) return;
      isRemote.current = true;
      audioRef.current.currentTime = s.currentTime;
      audioRef.current.pause();
      setState(prev => ({ ...prev, isPlaying: false }));
      setTimeout(() => { isRemote.current = false; }, 150);
    });
    socket.on('seek', (s) => {
      if (!audioRef.current || isElectron) return;
      isRemote.current = true;
      audioRef.current.currentTime = s.currentTime;
      setTimeout(() => { isRemote.current = false; }, 150);
    });

    return dispose;
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => setState(prev => ({ ...prev, currentTime: audio.currentTime }));
    const onMeta = () => setState(prev => ({ ...prev, duration: audio.duration || 0 }));
    const onPlay = () => { if (!isRemote.current) setState(prev => ({ ...prev, isPlaying: true })); };
    const onPause = () => { if (!isRemote.current) setState(prev => ({ ...prev, isPlaying: false })); };
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
    };
  }, []);

  const fmt = (t) => {
    if (!t || isNaN(t)) return '0:00';
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  };

  const copyLink = () => {
    const code = togetherConfig?.accessCode || '';
    const baseUrl = isElectron && serverStatus.url ? serverStatus.url : 'http://localhost:3000';
    const fullUrl = code ? `${baseUrl}/?mobile=1&code=${encodeURIComponent(code)}` : `${baseUrl}/?mobile=1`;
    navigator.clipboard.writeText(fullUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getShareUrl = () => {
    const code = togetherConfig?.accessCode || '';
    const base = isElectron && serverStatus.url ? serverStatus.url : 'http://localhost:3000';
    return code ? `${base}/?mobile=1&code=${encodeURIComponent(code)}` : `${base}/?mobile=1`;
  };

  const songTitle = state.songDetails?.title || 'Waiting for PC to play...';
  const songArt = state.songDetails?.albumArt || null;
  const progress = state.duration ? (state.currentTime / state.duration) * 100 : 0;

  return (
    <div className="flex flex-col h-full items-center justify-start p-6 gap-6 overflow-y-auto">
      {/* Header */}
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-2 mb-1">
          <Wifi size={18} className="text-indigo-400" />
          <h2 className="text-white font-bold text-lg">Live Sync</h2>
          <span className={`ml-auto text-xs px-2 py-0.5 rounded-full font-semibold ${isConnected ? 'bg-green-900 text-green-400' : 'bg-red-900 text-red-400'}`}>
            {isConnected ? '● Connected' : '○ Disconnected'}
          </span>
        </div>
        <p className="text-[#b3b3b3] text-xs">This device mirrors whatever plays on your PC in real-time.</p>
      </div>

      {/* PC ONLY: LAN Server Control */}
      {isElectron && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-sm bg-gradient-to-br from-[#1a1a1a] to-[#0f0f0f] rounded-2xl p-6 border border-white/10 flex flex-col gap-5 shadow-2xl"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className={`p-2 rounded-lg ${serverStatus.isRunning ? 'bg-indigo-500/20 text-indigo-400' : 'bg-gray-500/10 text-gray-400'}`}>
                <Wifi size={20} />
              </div>
              <div>
                <h3 className="text-white font-bold text-sm">Same Wi-Fi Server</h3>
                <p className="text-[10px] text-gray-500">Enable local LAN sync for mobile</p>
              </div>
            </div>
            <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold tracking-wider ${serverStatus.isRunning ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
              <div className={`w-1.5 h-1.5 rounded-full ${serverStatus.isRunning ? 'bg-green-400 animate-pulse' : 'bg-red-400'}`} />
              {serverStatus.isRunning ? 'ACTIVE' : 'INACTIVE'}
            </div>
          </div>

          <button
            onClick={handleToggleServer}
            className={`w-full flex items-center justify-center gap-2 py-3.5 rounded-xl font-bold text-sm transition-all duration-300
              ${serverStatus.isRunning
                ? 'bg-red-500/10 text-red-400 hover:bg-red-500/20 border border-red-500/20'
                : 'bg-indigo-600 text-white hover:bg-indigo-500 shadow-lg shadow-indigo-500/20 active:scale-95'}`}
          >
            <Power size={18} />
            {serverStatus.isRunning ? 'Stop Server' : 'Start Live Sync Server'}
          </button>

          {serverStatus.isRunning && serverStatus.url && (
            <div className="mt-1 p-4 bg-black/40 rounded-xl border border-white/5 space-y-3">
              <p className="text-[10px] text-indigo-300/70 font-medium uppercase tracking-widest">Same Wi-Fi Link</p>
              <div className="flex items-center justify-between gap-3 bg-white/5 rounded-lg px-3 py-2.5 border border-white/5">
                <code className="text-xs text-indigo-300 font-mono flex-1 truncate">
                  {getShareUrl()}
                </code>
                <button
                  onClick={copyLink}
                  className="text-gray-400 hover:text-white transition-colors flex-shrink-0"
                >
                  {copied ? <Check size={14} className="text-green-400" /> : <Copy size={14} />}
                </button>
              </div>
              <div className="flex flex-col items-center justify-center p-3 bg-white rounded-xl shadow-inner border border-white/10">
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(getShareUrl())}`}
                  alt="Scan to Connect"
                  className="w-32 h-32"
                />
                <p className="text-[9px] text-gray-800 mt-2 font-bold uppercase tracking-wider">Scan with your Phone</p>
              </div>
              <p className="text-[9px] text-gray-500 italic text-center">
                Works directly on the same Wi-Fi network. For remote friends, use Direct P2P in Together.
              </p>
            </div>
          )}
        </motion.div>
      )}

      {/* Now Playing Card */}
      <motion.div 
        layout
        className={`w-full max-w-sm bg-gradient-to-b from-[#1a1a2e] to-[#121212] rounded-2xl p-5 flex flex-col items-center gap-4 border border-white/5 shadow-2xl transition-all duration-500 ${!serverStatus.isRunning && isElectron ? 'opacity-40 grayscale pointer-events-none scale-95' : 'opacity-100 scale-100'}`}
      >
        {/* Album Art */}
        <div className="w-36 h-36 rounded-xl overflow-hidden bg-[#282828] flex items-center justify-center shadow-lg">
          {songArt
            ? <img src={songArt} alt="Album Art" className="w-full h-full object-cover" />
            : <Music2 size={48} className="text-[#555]" />}
        </div>

        {/* Title */}
        <div className="text-center">
          <p className="text-white font-bold text-sm truncate max-w-[240px]">{songTitle}</p>
          <p className="text-[#b3b3b3] text-xs mt-0.5">{state.songDetails?.artist || 'Local Library'}</p>
        </div>

        {/* Progress Bar */}
        <div className="w-full">
          <div className="w-full h-1 bg-[#3a3a3a] rounded-full overflow-hidden">
            <div className="h-full bg-indigo-500 rounded-full transition-all duration-500" style={{ width: `${progress}%` }} />
          </div>
          <div className="flex justify-between text-[10px] text-[#777] mt-1">
            <span>{fmt(state.currentTime)}</span>
            <span>{fmt(state.duration)}</span>
          </div>
        </div>

        {/* Playing indicator */}
        <div className={`flex items-center gap-2 text-xs font-semibold ${state.isPlaying ? 'text-indigo-400' : 'text-[#555]'}`}>
          {state.isPlaying ? (
            <><span className="animate-pulse">▶</span> Playing in sync</>
          ) : (
            <><span>⏸</span> Paused — waiting for PC</>
          )}
        </div>
      </motion.div>
      
      {/* Sync Delay Slider */}
      <div className="w-full max-w-sm bg-[#1a1a1a] rounded-xl p-4 border border-white/5 mb-6">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2 text-indigo-400">
            <Wifi size={18} />
            <span className="font-semibold text-sm">Sync Alignment</span>
          </div>
          <span className={`text-xs px-2 py-1 rounded font-mono ${syncDelay < 0 ? 'bg-red-500/20 text-red-400' : 'bg-green-500/20 text-green-400'}`}>
            {syncDelay > 0 ? '+' : ''}{syncDelay}ms
          </span>
        </div>
        
        <div className="flex flex-col gap-1 mb-4">
          <p className="text-[10px] text-gray-300">
            Phone too fast? Move <span className="text-red-400 font-bold">LEFT</span> (Negative)
          </p>
          <p className="text-[10px] text-gray-300">
            Phone too slow? Move <span className="text-green-400 font-bold">RIGHT</span> (Positive)
          </p>
        </div>

        <input
          type="range"
          min="-2000"
          max="2000"
          step="50"
          value={syncDelay}
          onChange={(e) => setSyncDelay(parseInt(e.target.value))}
          className="w-full h-2 bg-[#333] rounded-lg appearance-none cursor-pointer accent-indigo-500"
        />
        <div className="flex justify-between mt-2 text-[8px] text-gray-500 font-mono">
          <span>-2s (Slower)</span>
          <span>0ms</span>
          <span>+2s (Faster)</span>
        </div>
      </div>

      {/* Connect From Other Device */}
      <div className="w-full max-w-sm bg-[#1a1a1a] rounded-xl p-4 border border-white/5">
        <div className="flex items-center gap-2 mb-3">
          <Smartphone size={16} className="text-indigo-400" />
          <span className="text-white text-sm font-semibold">Connect Another Device</span>
        </div>
        <p className="text-[#777] text-xs mb-3">Open this URL on any device on the same Wi-Fi:</p>
        <div className="flex items-center gap-2 bg-[#2a2a2a] rounded-lg px-3 py-2">
          <span className="text-indigo-300 text-xs font-mono flex-1 truncate">
            {serverStatus.isRunning ? `${serverStatus.url}/?code=1234` : `Not running`}
          </span>
          <button onClick={copyLink} disabled={!serverStatus.isRunning && isElectron} className="text-[#b3b3b3] hover:text-white transition-colors disabled:opacity-30">
            {copied ? <Check size={14} className="text-green-400" /> : <Copy size={14} />}
          </button>
        </div>
        <p className="text-[#555] text-[10px] mt-2">Then open the Jam or Sync view on your phone.</p>
      </div>

      <audio ref={audioRef} preload="auto" crossOrigin="anonymous" />
    </div>
  );
}
