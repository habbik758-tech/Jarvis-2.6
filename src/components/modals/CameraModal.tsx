import React, { useRef, useState, useEffect } from 'react';
import { Camera, X, RefreshCw, Sparkles, AlertCircle, Upload, Check, Loader2 } from 'lucide-react';
import { useAssistant } from '../../context/AssistantContext';

interface CameraModalProps {
  onClose: () => void;
  initialMode?: 'photo' | 'selfie' | 'video' | 'open';
}

export const CameraModal: React.FC<CameraModalProps> = ({ onClose, initialMode = 'photo' }) => {
  const { speakText, settings } = useAssistant();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cameraSessionRef = useRef<number>(0);

  const [facingMode, setFacingMode] = useState<'user' | 'environment'>(
    initialMode === 'selfie' ? 'user' : 'environment'
  );
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analysisResult, setAnalysisResult] = useState<string | null>(null);
  const [promptText, setPromptText] = useState<string>('Is tasveer mein kya dikh raha hai? Vistaar se batao.');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);

  const companionName = 'J.A.R.V.I.S';

  const stopActiveStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  const clearCountdownTimer = () => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  };

  const startCamera = async (mode: 'user' | 'environment') => {
    const sessionId = ++cameraSessionRef.current;
    try {
      stopActiveStream();
      setErrorMsg(null);
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (sessionId !== cameraSessionRef.current) {
        newStream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = newStream;
      if (videoRef.current) {
        videoRef.current.srcObject = newStream;
      }
    } catch {
      if (sessionId !== cameraSessionRef.current) return;
      setErrorMsg('Camera access unavailable. You can upload a photo from your device below.');
    }
  };

  useEffect(() => {
    void startCamera(facingMode);
    return () => {
      cameraSessionRef.current += 1;
      stopActiveStream();
    };
  }, [facingMode]);

  useEffect(() => {
    return () => {
      clearCountdownTimer();
      cameraSessionRef.current += 1;
      stopActiveStream();
    };
  }, []);

  const toggleFacingMode = () => {
    setFacingMode((prev) => (prev === 'user' ? 'environment' : 'user'));
  };

  const takePhotoWithCountdown = (seconds = 0) => {
    clearCountdownTimer();
    if (seconds > 0) {
      let remaining = seconds;
      setCountdown(remaining);
      countdownTimerRef.current = setInterval(() => {
        remaining -= 1;
        if (remaining > 0) {
          setCountdown(remaining);
        } else {
          clearCountdownTimer();
          setCountdown(null);
          captureFrame();
        }
      }, 1000);
    } else {
      captureFrame();
    }
  };

  const captureFrame = () => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    setCapturedImage(dataUrl);
    void analyzeImage(dataUrl);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (uploadEvent) => {
        const result = uploadEvent.target?.result as string;
        setCapturedImage(result);
        void analyzeImage(result);
      };
      reader.readAsDataURL(file);
    }
  };

  const analyzeImage = async (base64Img: string) => {
    setIsAnalyzing(true);
    setAnalysisResult(null);
    try {
      const res = await fetch('/api/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Img,
          prompt: promptText,
          nickname: settings.nickname,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data.description) {
        setAnalysisResult(data.description);
        speakText(data.description);
      } else {
        setAnalysisResult(data.error || 'Photo analyze nahi ho saki.');
      }
    } catch {
      setAnalysisResult('Vision server error. Kripya dobara koshish karein.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const resetCamera = () => {
    setCapturedImage(null);
    setAnalysisResult(null);
    void startCamera(facingMode);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-zinc-950/80 backdrop-blur-xs">
      <div className="bg-[#faf8f5] dark:bg-[#09090b] border border-[var(--stonic-border)] rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[var(--stonic-border)] bg-white dark:bg-zinc-900 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Camera className="w-5 h-5 text-[#c85a32] dark:text-[#e07148]" />
            <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
              Camera Vision
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Camera Vision"
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#f3efe8] dark:hover:bg-zinc-800 text-zinc-500 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="relative bg-black flex-1 min-h-[260px] max-h-[360px] flex items-center justify-center overflow-hidden">
          {capturedImage ? (
            <img src={capturedImage} alt="Captured" className="w-full h-full object-contain" />
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
            />
          )}

          <canvas ref={canvasRef} className="hidden" />

          {countdown !== null && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/45">
              <span className="text-7xl font-editorial font-bold text-white">
                {countdown}
              </span>
            </div>
          )}

          {!capturedImage && !errorMsg && (
            <div className="absolute top-3 right-3">
              <button
                type="button"
                onClick={toggleFacingMode}
                className="min-w-[44px] min-h-[44px] rounded-xl bg-black/55 text-white backdrop-blur-md hover:bg-black/75 flex items-center justify-center transition"
                title="Switch Camera"
              >
                <RefreshCw className="w-5 h-5" />
              </button>
            </div>
          )}

          {errorMsg && !capturedImage && (
            <div className="p-6 text-center text-white space-y-3">
              <AlertCircle className="w-10 h-10 text-amber-400 mx-auto" />
              <p className="text-sm text-zinc-300">{errorMsg}</p>
              <label className="inline-flex items-center gap-2 min-h-[44px] px-4 bg-[#c85a32] rounded-xl text-white text-xs font-semibold cursor-pointer hover:bg-[#b24b26] transition">
                <Upload className="w-4 h-4" />
                Upload Photo
                <input type="file" accept="image/*" onChange={handleFileUpload} className="hidden" />
              </label>
            </div>
          )}
        </div>

        <div className="p-4 bg-white dark:bg-zinc-900 border-t border-[var(--stonic-border)] space-y-3">
          <div className="flex gap-2 overflow-x-auto pb-0.5 stonic-scroll text-xs">
            {[
              { label: 'Scene Analysis', prompt: 'Is tasveer mein kya dikh raha hai? Vistaar se batao.' },
              { label: 'Read Document', prompt: 'Is document / paper par kya likha hai? Text padh kar explain karo.' },
              { label: 'Room / Object', prompt: 'Mere room ya aas-paas ka vatavaran kaisa hai?' },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => setPromptText(item.prompt)}
                className={`min-h-[36px] px-3 rounded-xl whitespace-nowrap border transition ${
                  promptText === item.prompt
                    ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                    : 'bg-[#f3efe8] dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-[var(--stonic-border)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {!capturedImage ? (
            <div className="flex items-center justify-around pt-1">
              <label
                className="min-w-[44px] min-h-[44px] rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 cursor-pointer flex items-center justify-center transition"
                title="Upload image"
              >
                <Upload className="w-5 h-5" />
                <input type="file" accept="image/*" onChange={handleFileUpload} className="hidden" />
              </label>

              <button
                type="button"
                onClick={() => takePhotoWithCountdown(0)}
                className="w-16 h-16 rounded-full border-4 border-[#c85a32] dark:border-[#e07148] bg-white dark:bg-zinc-900 flex items-center justify-center p-1 shadow-md active:scale-95 transition"
                title="Capture Photo"
              >
                <div className="w-full h-full rounded-full bg-[#c85a32] dark:bg-[#e07148]" />
              </button>

              <button
                type="button"
                onClick={() => takePhotoWithCountdown(3)}
                className="min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 text-xs font-mono-tabular font-semibold"
              >
                3s Timer
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={resetCamera}
                className="flex-1 min-h-[44px] rounded-xl border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 font-medium text-xs hover:bg-[#f3efe8] dark:hover:bg-zinc-800 transition"
              >
                Retake
              </button>
              <button
                type="button"
                onClick={() => void analyzeImage(capturedImage)}
                disabled={isAnalyzing}
                className="flex-1 min-h-[44px] rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white font-semibold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                <span>{isAnalyzing ? 'Analyzing...' : 'Re-Analyze'}</span>
              </button>
            </div>
          )}

          {isAnalyzing && (
            <div className="p-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] flex items-center gap-2.5 text-xs text-zinc-800 dark:text-zinc-200">
              <Loader2 className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] animate-spin" />
              <span>{companionName} is analyzing the image...</span>
            </div>
          )}

          {analysisResult && (
            <div className="p-3.5 rounded-2xl bg-[#f3efe8]/70 dark:bg-zinc-800/70 border border-[var(--stonic-border)] max-h-36 overflow-y-auto stonic-scroll space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                <Check className="w-4 h-4" />
                <span>Vision Result</span>
              </div>
              <p className="text-xs leading-relaxed text-zinc-800 dark:text-zinc-200">
                {analysisResult}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
