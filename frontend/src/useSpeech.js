/**
 * 瀏覽器語音功能（Web Speech API）：語音轉文字與文字朗讀。
 *
 * - 語音辨識：Chrome 與 Edge 支援（webkitSpeechRecognition），Firefox 目前不支援。
 *   Chrome／Edge 的辨識會把聲音送到瀏覽器廠商的雲端服務，需要網路連線。
 * - 朗讀：大部分瀏覽器都支援 speechSynthesis，優先選用繁體中文（zh-TW）語音。
 * 不需要額外的 API 金鑰，也不會把聲音送到 LearnPilot 後端。
 */
import {useEffect, useRef, useState} from 'react';

const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
const synthesis = typeof window !== 'undefined' ? window.speechSynthesis : null;

// 把辨識錯誤代碼轉成中文說明。
function errorMessage(code) {
  return {
    'not-allowed': '瀏覽器拒絕使用麥克風，請在網址列左側允許麥克風權限後再試。',
    'service-not-allowed': '瀏覽器拒絕使用麥克風，請在網址列左側允許麥克風權限後再試。',
    'audio-capture': '找不到麥克風，請確認麥克風已連接。',
    network: '語音辨識需要網路連線，請檢查網路後再試。',
    'no-speech': '沒有聽到聲音，請再說一次。',
  }[code] || '語音辨識暫時無法使用，請改用文字輸入。';
}

// 從可用語音中挑選中文語音：zh-TW 優先，其次其他中文。
function chineseVoice() {
  const voices = synthesis?.getVoices() || [];
  return voices.find(v => v.lang === 'zh-TW') || voices.find(v => /^zh[-_](TW|HK|Hant)/i.test(v.lang)) || voices.find(v => /^zh/i.test(v.lang)) || null;
}

// 語音 hook。onFinal(text) 在使用者說完一句話時呼叫（交給呼叫端決定是否自動送出）。
// 回傳：supported（可否辨識）、listening、interim（辨識中的文字）、error、
// start()/stop() 控制麥克風，speak(text, onEnd) 朗讀，cancelSpeech() 停止朗讀，speaking。
export default function useSpeech(onFinal) {
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const recognition = useRef(null);
  const finalHandler = useRef(onFinal);
  finalHandler.current = onFinal;

  // 元件卸載時關掉麥克風並停止朗讀。
  useEffect(() => () => {recognition.current?.abort(); synthesis?.cancel();}, []);

  // 開始聆聽一句話；說完（停頓）後自動結束並回傳文字。
  function start() {
    if (!Recognition || listening) return;
    synthesis?.cancel(); setSpeaking(false);
    const r = new Recognition();
    r.lang = 'zh-TW';
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = '';
    r.onresult = event => {
      let partial = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const text = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += text; else partial += text;
      }
      setInterim(finalText + partial);
    };
    r.onerror = event => {if (event.error !== 'aborted') setError(errorMessage(event.error));};
    r.onend = () => {
      recognition.current = null;
      setListening(false); setInterim('');
      if (finalText.trim()) finalHandler.current?.(finalText.trim());
    };
    recognition.current = r;
    setError(''); setInterim(''); setListening(true);
    try {r.start();} catch {setListening(false); recognition.current = null; setError(errorMessage(''));}
  }

  // 提前結束聆聽；已聽到的內容仍會交給 onFinal。
  function stop() {recognition.current?.stop();}

  // 朗讀文字；正常唸完時呼叫 onEnd。
  function speak(text, onEnd) {
    if (!synthesis || !text) {onEnd?.(); return;}
    synthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-TW';
    const voice = chineseVoice();
    if (voice) utterance.voice = voice;
    utterance.rate = 1.05;
    let finished = false;
    // 被使用者中斷（按停止或開始說話）時不呼叫 onEnd，避免連續對話模式又自動開始聆聽。
    const done = interrupted => {if (finished) return; finished = true; setSpeaking(false); if (!interrupted) onEnd?.();};
    utterance.onend = () => done(false);
    utterance.onerror = event => done(['interrupted', 'canceled'].includes(event.error));
    setSpeaking(true);
    synthesis.speak(utterance);
  }

  function cancelSpeech() {synthesis?.cancel(); setSpeaking(false);}

  return {supported: !!Recognition, canSpeak: !!synthesis, listening, speaking, interim, error, start, stop, speak, cancelSpeech};
}
