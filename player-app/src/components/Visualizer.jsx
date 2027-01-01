import { useEffect, useRef } from 'react';

export default function Visualizer({ analyser, isPlaying }) {
  const canvasRef = useRef(null);
  const animationRef = useRef(null);

  useEffect(() => {
    if (!analyser || !canvasRef.current) return;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const draw = () => {
      animationRef.current = requestAnimationFrame(draw);
      analyser.getByteFrequencyData(dataArray);

      // Clear canvas
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const barWidth = (canvas.width / bufferLength) * 2.5;
      let barHeight;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        barHeight = dataArray[i] / 2;

        // Gradient for bars
        const gradient = ctx.createLinearGradient(0, canvas.height, 0, 0);
        gradient.addColorStop(0, '#ff0000'); // YT Red
        gradient.addColorStop(1, '#cc0000'); // Darker Red

        ctx.fillStyle = gradient;
        
        // Draw bar with rounded top (simulated by drawing a rectangle)
        // Adjust barHeight based on isPlaying (slowly fade out if paused)
        if (!isPlaying && barHeight > 0) {
            // we don't handle fading here, the dataArray will naturally zero out 
            // if we stop getting data, but analyser usually stops when audio is paused.
        }

        ctx.fillRect(x, canvas.height - barHeight, barWidth, barHeight);

        x += barWidth + 1;
      }
    };

    draw();

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [analyser, isPlaying]);

  return (
    <canvas
      ref={canvasRef}
      width={160}
      height={40}
      className="opacity-60 pointer-events-none"
    />
  );
}
