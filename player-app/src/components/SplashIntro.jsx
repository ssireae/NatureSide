import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Volume2, VolumeX, Play } from 'lucide-react';

export default function SplashIntro({ onFinished }) {
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [showPlayOverlay, setShowPlayOverlay] = useState(false);
  const videoRef = useRef(null);

  useEffect(() => {
    // Attempt unmuted autoplay first with lowered volume
    if (videoRef.current) {
      videoRef.current.volume = 0.3;
      const playPromise = videoRef.current.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            setIsVideoLoading(false);
          })
          .catch((error) => {
            console.log("Autoplay with sound blocked, trying muted...", error);
            // Autoplay was prevented, try muted autoplay
            if (videoRef.current) {
              videoRef.current.muted = true;
              setIsMuted(true);
              videoRef.current.play()
                .then(() => {
                  setIsVideoLoading(false);
                  // Show overlay to notify user they can unmute
                  setShowPlayOverlay(true);
                })
                .catch((err) => {
                  console.error("Muted autoplay also blocked:", err);
                  setIsVideoLoading(false);
                  setShowPlayOverlay(true);
                });
            }
          });
      }
    }
  }, []);

  const handleUnmute = (e) => {
    e.stopPropagation();
    if (videoRef.current) {
      videoRef.current.muted = false;
      setIsMuted(false);
      setShowPlayOverlay(false);
    }
  };

  const handleToggleMute = (e) => {
    e.stopPropagation();
    if (videoRef.current) {
      const nextMuted = !videoRef.current.muted;
      videoRef.current.muted = nextMuted;
      setIsMuted(nextMuted);
    }
  };

  const handleSkip = () => {
    if (videoRef.current) {
      videoRef.current.pause();
    }
    onFinished();
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black flex items-center justify-center overflow-hidden">
      {/* Loading state before video is ready */}
      <AnimatePresence>
        {isVideoLoading && (
          <motion.div
            initial={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-[#0a0a0f] flex flex-col items-center justify-center z-10"
          >
            <div className="w-16 h-16 border-4 border-t-emerald-500 border-r-transparent border-b-transparent border-l-transparent rounded-full animate-spin"></div>
            <p className="text-[#8888a4] mt-4 text-sm font-medium tracking-wide">Starting NatureSide...</p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Video element */}
      <video
        ref={videoRef}
        src="./Video Project.mp4"
        className="w-full h-full object-cover select-none pointer-events-none"
        playsInline
        onCanPlay={() => setIsVideoLoading(false)}
        onEnded={handleSkip}
      />

      {/* Controls Overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-black/30 flex flex-col justify-between p-8 pointer-events-none">
        {/* Top bar (Branding/Status) */}
        <div className="flex justify-between items-center w-full">
          <div className="flex items-center gap-3">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-white/80 text-xs font-semibold tracking-widest uppercase">INTRODUCING NATURESIDE</span>
          </div>
        </div>

        {/* Bottom controls */}
        <div className="flex justify-between items-center w-full mt-auto">
          {/* Mute/Unmute option */}
          <div className="pointer-events-auto">
            {showPlayOverlay ? (
              <button
                onClick={handleUnmute}
                className="flex items-center gap-2.5 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 backdrop-blur-md text-emerald-400 hover:text-emerald-300 rounded-full px-5 py-2.5 text-xs font-semibold tracking-wider uppercase transition-all duration-300 active:scale-95 shadow-[0_0_15px_rgba(16,185,129,0.15)] cursor-pointer"
              >
                <Play size={14} className="fill-current" />
                Unmute Audio
              </button>
            ) : (
              <button
                onClick={handleToggleMute}
                className="w-10 h-10 flex items-center justify-center bg-white/5 hover:bg-white/10 border border-white/10 backdrop-blur-md text-white rounded-full transition-all duration-300 active:scale-95 cursor-pointer"
                title={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
            )}
          </div>

          {/* Premium Glassmorphic Skip Button */}
          <button
            onClick={handleSkip}
            className="pointer-events-auto flex items-center gap-2.5 bg-white/10 hover:bg-white/25 border border-white/15 backdrop-blur-md text-white rounded-full px-6 py-2.5 text-xs font-bold tracking-widest uppercase transition-all duration-300 hover:border-white/30 hover:shadow-[0_0_20px_rgba(255,255,255,0.1)] active:scale-95 cursor-pointer"
          >
            Skip Intro
          </button>
        </div>
      </div>
    </div>
  );
}
