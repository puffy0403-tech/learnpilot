/**
 * 主要功能元件：固定事項編輯（Reservations）、週曆（Calendar）、
 * 讀書倒數計時與提醒（StudyClock）、學習週報／月報（Reports）。
 */
import React,{useEffect,useState,useRef} from 'react';
import ReportCharts from './ReportCharts.jsx';
// 把 Date 轉成本地時區的 YYYY-MM-DD 字串。
export const dateISO=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
// 項目的開始時間：優先用 start_time，否則從內容中找「08:00-…」這類時間範圍，都沒有則預設 08:00。
const planStart=r=>r.start_time||((r.content||'').match(/(?:^|[^0-9])([0-9]{1,2}:[0-9]{2})\s*[-–—~～至]/)?.[1]?.padStart(5,'0'))||'08:00';
// HH:MM 轉成當天的分鐘數。
const timeMinutes=t=>Number((t||'08:00').slice(0,2))*60+Number((t||'08:00').slice(3));
// 項目類型：study（讀書）、blocked（保留空白）、todo（固定待辦）；舊資料沒有 kind 時依科目名稱判斷。
const itemKind=r=>['blocked','todo','study'].includes(r.kind)?r.kind:({'保留空白':'blocked','固定待辦':'todo'}[r.subject]||'study');
const kindName=r=>({blocked:'保留空白',todo:'固定待辦',study:'讀書計畫'}[itemKind(r)]||'讀書計畫');
// 項目開始時間的時間戳記（毫秒），用於開始學習提醒。
const stamp=r=>new Date(`${r.date}T${r.start_time||'08:00'}:00`).getTime();
// 固定事項編輯器：新增、修改、移除「保留空白」與「固定待辦」。
export function Reservations({items,setItems,start,title='先保留空白時間與固定待辦',description='保留時間不會排入學習。固定待辦也會佔用時段；AI 只安排剩餘空檔（依每日開始時間至 22:00）。'}){return <><h3>{title}</h3><p>{description}</p>{items.map((r,i)=><div className={'planrow reservation-row '+itemKind(r)} key={i}><span className="reservation-kind">{kindName(r)}</span><label>日期<input type="date" value={r.date} onChange={e=>setItems(items.map((x,j)=>j===i?{...x,date:e.target.value}:x))}/></label><label>開始時間<input type="time" value={r.start_time} onChange={e=>setItems(items.map((x,j)=>j===i?{...x,start_time:e.target.value}:x))}/></label><label>分鐘<input type="number" min="1" max="1440" value={r.minutes} onChange={e=>setItems(items.map((x,j)=>j===i?{...x,minutes:e.target.valueAsNumber}:x))}/></label><label>說明<input value={r.content} onChange={e=>setItems(items.map((x,j)=>j===i?{...x,content:e.target.value}:x))}/></label><button className="ghost" onClick={()=>setItems(items.filter((_,j)=>j!==i))}>移除</button></div>)}<div className="actions">{[['blocked','保留空白'],['todo','固定待辦']].map(([kind,label])=><button key={kind} className={'ghost reservation-add '+kind} onClick={()=>setItems([...items,{date:start,start_time:'12:00',minutes:120,subject:label,content:'',kind}])}>＋{label}</button>)}</div></>}
// 一週行事曆：每列兩小時、共 12 列。點選讀書項目可查看詳情、勾選完成、填寫回饋或開始倒數；
// 也可切換多選模式，一次完成多個讀書項目。
export function Calendar({rows,start,onStart,onComplete,onBulkComplete,renderFeedback}) {
  // 跨越兩小時格子的項目拆成多段，每段只顯示在所屬的格子中；
  // segment=true 代表這是長項目的其中一段。
  const segments=rows.flatMap((r,itemIndex)=>{
    const beginAt=timeMinutes(planStart(r)),duration=Number(r.minutes),end=beginAt+duration;
    const parts=[];
    for(let slot=Math.floor(beginAt/120);slot<12&&slot*120<Math.max(beginAt+1,end);slot++){
      const begin=Math.max(beginAt,slot*120),finish=Math.min(end,(slot+1)*120);
      parts.push({...r,kind:itemKind(r),itemIndex,key:`${r.plan_item_id||'legacy-'+itemIndex}/${slot}`,
        start_time:`${String(Math.floor(begin/60)).padStart(2,'0')}:${String(begin%60).padStart(2,'0')}`,
        minutes:Math.max(0,finish-begin),original_start:planStart(r),original_minutes:duration,
        segment:duration>120||end>(Math.floor(beginAt/120)+1)*120});
    }
    return parts;
  });
  const [selectedKey,select]=useState(null),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const [multi,setMulti]=useState(false),[picked,setPicked]=useState([]),[bulkMessage,setBulkMessage]=useState('');
  const [currentDay,setCurrentDay]=useState(()=>dateISO(new Date()));
  const selected=segments.find(r=>r.key===selectedKey);
  useEffect(()=>{const id=setInterval(()=>setCurrentDay(dateISO(new Date())),30000);return()=>clearInterval(id)},[]);
  const dates=Array.from({length:7},(_,i)=>{const d=new Date(start+'T00:00:00');d.setDate(d.getDate()+i);return dateISO(d)});
  const completed=r=>r.kind==='study'&&r.completed===true;
  const label=r=>completed(r)?'✓ 已完成':kindName(r);
  // 多選時可選取的項目：本週、未完成、已有 plan_item_id 的讀書項目（同一項目的多段只算一次）。
  const eligible=rows.filter(r=>itemKind(r)==='study'&&!r.completed&&r.plan_item_id&&dates.includes(r.date));
  const eligibleIds=[...new Set(eligible.map(r=>r.plan_item_id))];
  const chosen=picked.filter(id=>eligibleIds.includes(id));
  function toggleItem(id){setPicked(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id]);setBulkMessage('');setError('')}
  // 一次完成所有已選取的讀書項目。
  async function completePicked(){
    if(saving||!chosen.length)return;
    setSaving(true);setError('');setBulkMessage('');
    try{await onBulkComplete(chosen);setPicked([]);setBulkMessage(`已完成 ${chosen.length} 項讀書計畫，並同步更新學習紀錄。`)}
    catch(e){setError(e.message||'批次儲存失敗，請重試。')}
    finally{setSaving(false)}
  }
  // 切換目前點選項目的完成狀態。
  async function changeCompletion(value){
    if(saving||!selected)return;
    setSaving(true);setError('');
    try{await onComplete(selected.itemIndex,value)}catch(e){setError(e.message||'儲存失敗，請重試。')}
    finally{setSaving(false)}
  }
  function close(){if(!saving){select(null);setError('')}}
  return <>
    {onBulkComplete&&<div className="calendar-bulk-controls">
      <div className="actions"><button className="ghost" disabled={saving} aria-pressed={multi} onClick={()=>{setMulti(!multi);setPicked([]);select(null);setError('');setBulkMessage('')}}>{multi?'結束多選':'多選讀書計畫'}</button>
      {multi&&<><button className="ghost" disabled={saving||!eligibleIds.length} onClick={()=>{setPicked(eligibleIds);setBulkMessage('')}}>全選本週未完成</button><button className="ghost" disabled={saving||!chosen.length} onClick={()=>setPicked([])}>清除選取</button><button disabled={saving||!chosen.length} onClick={completePicked}>{saving?'正在儲存…':`一鍵完成已選取的讀書計畫（${chosen.length} 項）`}</button></>}</div>
      {multi&&<p>點選下方讀書卡片可選取或取消選取。已選 {chosen.length} 項；同一計畫的跨時段分段只計算一次。已完成、固定待辦及保留空白不列入選取。</p>}
      {bulkMessage&&<p className="success" role="status">{bulkMessage}</p>}
      {error&&!selected&&<p className="error" role="alert">{error}</p>}
    </div>}
    <div className="calendar-legend" aria-label="日曆顏色說明">
      <span className="legend blocked">保留空白</span><span className="legend todo">固定待辦</span>
      <span className="legend study">讀書計畫</span><span className="legend completed">✓ 已完成</span><span className="legend today">今天</span>
    </div>
    <div className="calendar-scroll"><table className="week-calendar"><thead><tr><th>時段</th>
      {dates.map(d=><th key={d} className={d===currentDay?'today-column':''} aria-current={d===currentDay?'date':undefined}>
        {['週一','週二','週三','週四','週五','週六','週日'][(new Date(d+'T00:00:00').getDay()+6)%7]}<small>{d}</small>
        {d===currentDay&&<span className="today-badge">今天</span>}
      </th>)}
    </tr></thead><tbody>{Array.from({length:12},(_,slot)=><tr key={slot}>
      <th>{String(slot*2).padStart(2,'0')}:00<br/>–{String(slot*2+2).padStart(2,'0')}:00</th>
      {dates.map(d=>{
        const items=segments.filter(r=>r.date===d&&timeMinutes(r.start_time)<slot*120+120&&timeMinutes(r.start_time)+Math.max(1,r.minutes)>slot*120);
        return <td key={d} className={(d===currentDay?'today-column ':'')+(!items.length?'empty-slot':'')}>
          {!items.length&&<span className="empty-label">空白／未安排</span>}
          {items.map(r=><button data-kind={r.kind} data-completed={completed(r)?'true':'false'} className={'task '+r.kind+(completed(r)?' completed':'')+(multi&&chosen.includes(r.plan_item_id)?' bulk-selected':'')} key={r.key} disabled={saving||(multi&&!eligibleIds.includes(r.plan_item_id))} aria-pressed={multi?chosen.includes(r.plan_item_id):undefined} onClick={()=>{if(multi){toggleItem(r.plan_item_id)}else{select(r.key);setError('')}}}>
            {multi&&eligibleIds.includes(r.plan_item_id)&&<span className="selection-label">{chosen.includes(r.plan_item_id)?'☑ 已選取':'☐ 選取'}</span>}
            <small className="kind-label">{label(r)}</small><b>{r.subject}</b>
            <span>{r.start_time} · {r.minutes} 分鐘</span><span className="preview">{r.content||'點選查看詳細內容'}</span>
          </button>)}
        </td>;
      })}
    </tr>)}</tbody></table></div>
    {selected&&<div className="modal-backdrop" onClick={close}>
      <section role="dialog" aria-modal="true" aria-label="時段詳細計畫" className="modal" onClick={e=>e.stopPropagation()}>
        <button className="ghost" autoFocus disabled={saving} onClick={close}>關閉</button><h2>{selected.subject}</h2>
        <p className={'detail-kind '+selected.kind+(completed(selected)?' completed':'')}>{label(selected)}</p>
        <dl className="plan-details">
          {selected.segment&&<><dt>原計畫</dt><dd>{selected.original_start} 開始，共 {selected.original_minutes} 分鐘；以下為目前點選時段。</dd></>}
          <dt>日期</dt><dd>{selected.date}</dd><dt>起始時間</dt><dd>{planStart(selected)}</dd>
          <dt>結束時間</dt><dd>{(()=>{const end=timeMinutes(planStart(selected))+Number(selected.minutes);return `${String(Math.floor(end/60)).padStart(2,'0')}:${String(end%60).padStart(2,'0')}`})()}</dd>
          <dt>{selected.kind==='study'?'讀書時數':'佔用時數'}</dt><dd>{selected.minutes} 分鐘（{(selected.minutes/60).toFixed(2)} 小時）</dd>
          <dt>{selected.kind==='study'?'讀書計畫':'事項說明'}</dt><dd><pre>{selected.content||'尚未填寫內容'}</pre></dd>
        </dl>
        {selected.kind==='study'&&<>
          {onComplete&&<div className="completion-control">
            <label><input type="checkbox" checked={completed(selected)} disabled={saving} onChange={e=>changeCompletion(e.target.checked)}/>已完成這項讀書計畫</label>
            {selected.segment&&<small>完成標記會套用至此原計畫的所有分段。</small>}
            <small>勾選後依計畫日期與分鐘自動加入學習紀錄；取消時移除對應的自動紀錄，保留手動紀錄。</small>
            {saving&&<p role="status">正在儲存完成狀態…</p>}
            {error&&<p className="error" role="alert">{error}</p>}
          </div>}
          {completed(selected)&&renderFeedback?.(selected)}
          {onStart&&<button disabled={saving} onClick={()=>{onStart(selected);select(null)}}>開始倒計時</button>}
        </>}
      </section>
    </div>}
  </>;
}
// 讀書倒數計時器與提醒：
// - 計時狀態存在 localStorage（依使用者區分），重新整理頁面也不會中斷。
// - 啟用提醒後，倒數結束或讀書項目開始時間到時，會播放提示音並顯示瀏覽器通知。
// - controller 讓日曆中的「開始倒計時」按鈕可以啟動計時器。
export function StudyClock({rows,userId,controller}){const key=`learnpilot-timer-${userId}`;const [timer,setTimer]=useState(()=>{try{return JSON.parse(localStorage.getItem(key))}catch{return null}}),[now,setNow]=useState(Date.now()),[enabled,setEnabled]=useState(false),[alarm,setAlarm]=useState('');const audio=useRef(null),seen=useRef(new Set());
function ring(text){setAlarm(text);if(enabled&&audio.current){const ctx=audio.current;ctx.resume();for(let i=0;i<3;i++){let o=ctx.createOscillator(),g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.frequency.value=880;g.gain.value=.15;o.start(ctx.currentTime+i*.4);o.stop(ctx.currentTime+i*.4+.2)}}if(enabled&&window.Notification?.permission==='granted')new Notification('LearnPilot 學習提醒',{body:text})}
// 供外部呼叫：以讀書項目的分鐘數開始倒數。
controller.current=r=>{if(!(r.minutes>0))return;setTimer({label:r.subject,end:Date.now()+r.minutes*60000,left:r.minutes*60000,running:true})};
useEffect(()=>{localStorage.setItem(key,JSON.stringify(timer))},[timer,key]);useEffect(()=>{let id=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(id)},[]);
// 每秒檢查：倒數是否結束，以及是否有讀書項目在這一分鐘內開始（每個項目只提醒一次）。
useEffect(()=>{if(timer?.running&&timer.end<=now){setTimer({...timer,running:false,left:0});ring(`${timer.label}：讀書倒計時結束！`)}if(enabled)for(const r of rows){if(r.kind&&r.kind!=='study')continue;let t=stamp(r),id=`${r.date}/${r.start_time}/${r.subject}`;if(now>=t&&now<t+60000&&!seen.current.has(id)){seen.current.add(id);ring(`開始學習：${r.subject}（${r.minutes} 分鐘）`)}}},[now,enabled]);let left=timer?Math.max(0,timer.running?timer.end-now:timer.left):0;
return <section className="clock"><div className="actions"><button className="ghost" onClick={async()=>{try{audio.current ||= new (window.AudioContext||window.webkitAudioContext)();await audio.current.resume();setEnabled(true);if(window.Notification&&Notification.permission==='default')await Notification.requestPermission()}catch{setAlarm('瀏覽器無法播放音效，仍會顯示畫面提醒。')}}}>{enabled?'提醒音效已啟用':'啟用學習提醒與鬧鐘'}</button><small>頁面開啟時提醒；關閉網頁不會響鈴。</small></div>{timer&&<><b>{timer.label} · {String(Math.floor(left/3600000)).padStart(2,'0')}:{String(Math.floor(left/60000)%60).padStart(2,'0')}:{String(Math.ceil(left/1000)%60).padStart(2,'0')}</b><div className="actions"><button onClick={()=>setTimer({...timer,running:!timer.running,left,end:Date.now()+left})} disabled={left===0}>{timer.running?'暫停':'繼續'}</button><button className="ghost" onClick={()=>setTimer(null)}>結束計時</button></div></>}{alarm&&<p role="alert" className="success">{alarm} <button className="ghost" onClick={()=>setAlarm('')}>關閉提醒</button></p>}</section>}
// 學習週報／月報：選擇類型與期間內任一天後自動向後端取得預覽，可儲存為報告快照。
export function Reports({logs,goals,onSave,busy,request}){
 const [mode,S]=useState('week'),[anchor,A]=useState(dateISO(new Date())),[preview,P]=useState(null),[error,E]=useState(''),[loading,L]=useState(false),[retry,R]=useState(0);
 // 期間或資料變動時重新取得預覽；active 旗標避免較晚回來的舊請求覆蓋新結果。
 useEffect(()=>{let active=true;L(true);E('');P(null);request(`/reports/preview?mode=${mode}&anchor=${anchor}`,undefined,'GET').then(r=>{if(active)P(r)}).catch(e=>{if(active)E(e.message)}).finally(()=>{if(active)L(false)});return()=>{active=false}},[mode,anchor,logs,goals,request,retry]);
 const entries=preview?JSON.parse(preview.snapshot).logs:[];
 return <section><h2>產生學習週報／月報</h2><div className="grid"><label>報告類型<select value={mode} onChange={e=>S(e.target.value)}><option value="week">每週</option><option value="month">每月</option></select></label><label>選擇期間內日期<input type="date" value={anchor} onChange={e=>e.target.value&&A(e.target.value)}/></label></div>{loading&&<p role="status">正在計算報告與學習成效…</p>}{error&&<p className="error" role="alert">{error}<button className="ghost" onClick={()=>R(n=>n+1)}>重試</button></p>}{preview&&<><ReportCharts report={preview}/><p><small>依目前紀錄、回饋與目標計算；月目標按該月天數 ÷ 7 換算。儲存後保留當時內容。</small></p><div className="actions"><button disabled={busy||loading} onClick={()=>onSave({mode,anchor})}>儲存報告到我的帳號</button><button className="ghost" onClick={()=>{const url=URL.createObjectURL(new Blob([preview.content],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`LearnPilot-${mode}-${preview.period_start}.txt`;a.click();URL.revokeObjectURL(url)}}>下載報告</button></div><details><summary>本期學習筆記與困難點</summary>{entries.map(r=><article key={r.id}>{r.study_date} · {r.subject}：{r.note||'無筆記'}{r.feedback&&<p>主題：{r.feedback.topic||'未填'} · 困難點：{r.feedback.difficulty||'未填'}</p>}</article>)}</details></>}</section>
}
