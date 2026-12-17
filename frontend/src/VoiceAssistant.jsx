/**
 * AI 語音助理頁：用說話和 AI 討論讀書計畫，AI 會直接修改目前顯示於日曆的計畫。
 * 每次修改後都可以「復原上一次修改」。語音辨識與朗讀使用瀏覽器內建功能（見 useSpeech.js）。
 */
import React, {useEffect, useRef, useState} from 'react';
import useSpeech from './useSpeech.js';
import DailyPlan from './DailyPlan.jsx';

// 給使用者參考的說法。
const examples = [
  '把明天的英文改到晚上七點，讀一個半小時',
  '週三太忙了，把那天的讀書項目都移到週六下午',
  '週五早上九點幫我加三十分鐘的統計複習',
  '這週哪一天讀太多了？幫我平均一點',
];

// 只把角色與文字送給後端，最多保留最近 20 則，避免請求過大。
const history = messages => messages.slice(-20).map(m => ({role: m.role, content: m.content}));

export default function VoiceAssistant({request, plan, rows, onUpdated}) {
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [readAloud, setReadAloud] = useState(true);
  const [handsFree, setHandsFree] = useState(false);
  // 上一次修改：previous=修改前內容、after=修改後內容（復原時用來確認計畫沒有被其他地方改過）。
  const [lastChange, setLastChange] = useState(null);
  const bottom = useRef(null);
  // 送出時使用最新的計畫與對話，避免語音辨識的回呼拿到過期的狀態。
  const latest = useRef({plan, messages, pending});
  latest.current = {plan, messages, pending};
  const speech = useSpeech(spoken => send(spoken));

  // 換了一份計畫就重新開始對話。
  useEffect(() => {setMessages([]); setLastChange(null); setError(''); speech.cancelSpeech();}, [plan?.id]);
  useEffect(() => {bottom.current?.scrollIntoView({block: 'nearest', behavior: 'smooth'});}, [messages.length, pending]);

  // 送出一句話給助理；AI 若修改了計畫，通知上層更新日曆。
  async function send(message) {
    const {plan: current, messages: past, pending: busy} = latest.current;
    const content = (message || '').trim();
    if (!content || busy || !current) return;
    setPending(true); setError(''); setText('');
    setMessages(m => [...m, {role: 'user', content}]);
    try {
      const r = await request(`/plans/${current.id}/assistant`, {messages: history(past), message: content, original_content: current.content});
      setMessages(m => [...m, {role: 'assistant', content: r.reply, changes: r.changes, applied: r.applied}]);
      if (r.applied) {
        setLastChange({previous: r.previous_content, after: r.plan.content});
        onUpdated(r.plan, r.items);
      }
      // 朗讀回覆；連續對話模式下唸完後自動再開始聆聽。
      const next = () => {if (handsFree && speech.supported) speech.start();};
      if (readAloud) speech.speak(r.reply, next); else next();
    } catch (e) {
      // 失敗時移除剛送出的那句，讓使用者可以重說；文字放回輸入框。
      setMessages(m => m.slice(0, -1)); setText(content); setError(e.message);
    } finally {
      setPending(false);
    }
  }

  // 復原上一次 AI 修改。
  async function undo() {
    if (!lastChange || pending) return;
    setPending(true); setError('');
    try {
      const r = await request(`/plans/${plan.id}/assistant/undo`, {previous_content: lastChange.previous, original_content: plan.content});
      onUpdated(r.plan, r.items);
      setLastChange(null);
      setMessages(m => [...m, {role: 'assistant', content: '已復原上一次的修改。', applied: true, changes: []}]);
      if (readAloud) speech.speak('已復原上一次的修改。');
    } catch (e) {
      setError(e.message);
    } finally {
      setPending(false);
    }
  }

  if (!plan) return <section><h2>AI 語音助理</h2><p>目前還沒有讀書計畫。請先到「AI 規劃對話」或「AI Study Plan」建立並儲存一份計畫，再回來用語音調整。</p></section>;

  const canUndo = lastChange && lastChange.after === plan.content;
  const micLabel = speech.listening ? '聆聽中…再按一下結束' : speech.speaking ? '停止朗讀並開始說話' : '按一下開始說話';
  return <>
    <section className="voice-intro">
      <h2>AI 語音助理</h2>
      <p>直接用說的告訴我想怎麼調整讀書計畫，我會回覆你並<strong>立即修改</strong>目前顯示於日曆的計畫：<b>{plan.plan_number}</b>（{plan.week_start} 起的一週）。改錯了可以按「復原上一次修改」。</p>
      {!speech.supported && <p className="error" role="alert">這個瀏覽器不支援語音辨識，請改用 Chrome 或 Edge；仍可在下方輸入文字對話。</p>}
    </section>
    <div className="voice-layout">
      <section className="voice-panel">
        <div className="voice-controls">
          <button type="button" className={'voice-mic' + (speech.listening ? ' listening' : '')} disabled={!speech.supported || pending}
            aria-pressed={speech.listening} onClick={() => speech.listening ? speech.stop() : speech.start()}>
            <span aria-hidden="true">🎤</span>{micLabel}
          </button>
          <div className="voice-options">
            <label><input type="checkbox" checked={readAloud} onChange={e => {setReadAloud(e.target.checked); if (!e.target.checked) speech.cancelSpeech();}}/>朗讀 AI 回覆</label>
            <label><input type="checkbox" checked={handsFree} disabled={!speech.supported} onChange={e => setHandsFree(e.target.checked)}/>連續對話（唸完自動再聽）</label>
            {speech.speaking && <button type="button" className="ghost" onClick={speech.cancelSpeech}>停止朗讀</button>}
          </div>
        </div>
        {speech.listening && <p className="voice-interim" role="status">{speech.interim || '請開始說話…'}</p>}
        {speech.error && <p className="error" role="alert">{speech.error}</p>}
        <div className="chat-messages voice-messages" role="log" aria-label="語音助理對話紀錄" aria-live="polite" aria-busy={pending}>
          <div className="chat-bubble assistant"><b>語音助理</b><p>嗨！想調整哪一天、哪個科目？例如「把明天的英文改到晚上七點」。</p></div>
          {messages.map((m, i) => <div className={'chat-bubble ' + m.role} key={i}>
            <b>{m.role === 'user' ? '你' : '語音助理'}</b><p>{m.content}</p>
            {m.changes?.length > 0 && <ul className="voice-changes" aria-label="已套用的修改">{m.changes.map((c, j) => <li key={j}>{c}</li>)}</ul>}
            {m.role === 'assistant' && m.applied && m.changes?.length > 0 && <small className="voice-applied">✓ 已更新計畫</small>}
          </div>)}
          {pending && <p className="chat-pending" role="status">正在思考並調整計畫…</p>}
          <div ref={bottom}/>
        </div>
        {!messages.length && <div className="chat-examples">{examples.map(x => <button key={x} className="ghost" disabled={pending} onClick={() => send(x)}>{x}</button>)}</div>}
        <form onSubmit={e => {e.preventDefault(); send(text);}}>
          <label htmlFor="voice-text">也可以用打字</label>
          <div className="voice-text-row">
            <input id="voice-text" maxLength={3000} value={text} disabled={pending} placeholder="例如：週四的統計改成 60 分鐘" onChange={e => setText(e.target.value)}/>
            <button disabled={pending || !text.trim()}>傳送</button>
          </div>
        </form>
        <div className="voice-footer">
          <button type="button" className="ghost" disabled={!canUndo || pending} onClick={undo}>復原上一次修改</button>
          <button type="button" className="ghost" disabled={pending || !messages.length} onClick={() => {setMessages([]); speech.cancelSpeech();}}>清除對話</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <p><small>語音辨識使用瀏覽器內建功能（建議 Chrome 或 Edge），需要網路與麥克風權限。已完成的項目不會被修改。</small></p>
      </section>
      <section className="voice-plan"><h2>目前計畫</h2><DailyPlan rows={rows}/></section>
    </div>
  </>;
}
