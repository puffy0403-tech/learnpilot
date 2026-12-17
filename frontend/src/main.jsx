/**
 * LearnPilot 前端進入點與主畫面（App）。
 *
 * 負責登入狀態、從後端載入資料（目標、學習紀錄、計畫、報告），
 * 並依左側選單切換各頁面：學習日曆、目標進度、學習紀錄、AI 規劃對話、
 * 計畫編輯（AI Study Plan）、學習報告與個人資料。
 */
import React,{useEffect,useState,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import './style.css';
import PlanningChat from './PlanningChat.jsx';
import GoalProgress from './GoalProgress.jsx';
import LearningFeedback from './LearningFeedback.jsx';
import {currentWeekGoals,weekRange} from './weeklyGoals.js';
import DailyPlan from './DailyPlan.jsx';
import DailyEncouragement from './DailyEncouragement.jsx';
import PlanConversation from './PlanConversation.jsx';
import VoiceAssistant from './VoiceAssistant.jsx';
import StudyLogHistory from './StudyLogHistory.jsx';
import PersonalArchive,{SavedReports} from './PersonalArchive.jsx';
import PasswordRecovery,{consumeResetToken} from './PasswordRecovery.jsx';
import {Reservations,Calendar,StudyClock,Reports} from './features.jsx';
// 後端 API 位址，可用 VITE_API_URL 覆寫。
const API=import.meta.env.VITE_API_URL||'http://localhost:8000';
// 呼叫後端 API 的共用函式：自動帶上登入 cookie 並送出 JSON；
// 回應失敗時丟出含後端中文錯誤訊息的 Error。
async function request(path,body,method='POST'){
 const r=await fetch(API+path,{method,credentials:'include',headers:{'Content-Type':'application/json'},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 const j=await r.json();if(!r.ok)throw new Error(typeof j.detail==='string'?j.detail:'輸入資料有誤');return j;
}
// 把 Date 轉成本地時區的 YYYY-MM-DD 字串。
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const today=()=>iso(new Date());
// 本週（next=true 時為下週）的週一日期。
function monday(next=false){let d=new Date();d.setDate(d.getDate()-(d.getDay()+6)%7+(next?7:0));return iso(d)}
const days=['週一','週二','週三','週四','週五','週六','週日'];
// 讀書項目在目前兩小時格子內還能使用的分鐘數。
const slotLimit=r=>{const t=r.start_time||'08:00';return 120-(Number(t.slice(0,2))*60+Number(t.slice(3)))%120};
// 新增計畫項目時的預設內容（下週一 08:00、30 分鐘的讀書項目）。
const blank=()=>({date:monday(true),subject:'',minutes:30,content:'',start_time:'08:00',kind:'study'});
function App(){
// 目前日期；每 30 秒、視窗重新取得焦點或切回分頁時更新，跨日後畫面會自動換到新的一天。
const [currentDate,setCurrentDate]=useState(today);
useEffect(()=>{const refresh=()=>setCurrentDate(today());const timer=setInterval(refresh,30000);window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);return()=>{clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh)}},[]);
// 密碼重設：從網址取得的重設 token，以及是否顯示「忘記密碼」畫面。
const [resetToken,RT]=useState(consumeResetToken),[forgotPassword,FP]=useState(false);
// 主要狀態（為了簡短，setter 使用縮寫）：
// S=登入資訊 R=是否已確認登入狀態 P=目前頁面 D=後端資料 E=錯誤訊息 M=成功訊息 B=處理中
// Q=註冊模式 W=編輯中的讀書項目 N=計畫備註 T=計畫週起始日 I=正在編輯的已存計畫
// C=日曆顯示的項目 CS=日曆的週起始日
const [session,S]=useState(null),[ready,R]=useState(false),[page,P]=useState('我的學習日曆'),[data,D]=useState({goals:[],study_logs:[],plans:[],reports:[]}),[error,E]=useState(''),[message,M]=useState(''),[busy,B]=useState(false),[register,Q]=useState(false),[rows,W]=useState([blank()]),[notes,N]=useState(''),[start,T]=useState(monday(true)),[editing,I]=useState(null),[calendar,C]=useState([]),[calendarStart,CS]=useState(monday(true));
// AI 對話確認的可用時段（null 代表不限制）。
const [availability,AW]=useState(null);
// 日曆顯示中計畫的備註。
const [calendarNotes,CN]=useState('');
// 目前草稿來源的 AI 對話快照 id，儲存計畫時一併綁定。
const [chatSnapshotId,SI]=useState(null);
// 每日讀書開始時間，鍵為星期（"0"=週一 … "6"=週日）。
const [dailyStarts,DS]=useState({});
// 固定事項（保留空白與固定待辦）；timerControl 讓日曆可以啟動倒數計時；
// calendarSnapshot 記錄日曆目前顯示的計畫版本，用來避免勾選到過期的資料。
const [fixed,F]=useState([]);const timerControl=useRef(null);const calendarSnapshot=useRef(null);
// 開啟頁面時確認是否已登入。
useEffect(()=>{request('/auth/session',undefined,'GET').then(S).catch(e=>{if(e.message!=='請重新登入')E(e.message)}).finally(()=>R(true))},[]);
// 重新載入目前使用者的所有資料。
async function load(){let result={};for(let table of ['goals','study_logs','plans'])result[table]=await request('/data/'+table,undefined,'GET');result.reports=await request('/reports',undefined,'GET');D(result)}
useEffect(()=>{if(session)load().catch(e=>E(e.message))},[session?.user.id]);
// 執行使用者操作的共用包裝：顯示處理中、清除舊訊息、成功時顯示提示、失敗時顯示錯誤。
async function act(fn,success){B(true);E('');M('');try{await fn();if(success)M(success)}catch(e){E(e.message)}finally{B(false)}}
async function api(path,body){return request(path,body)}
// 新增（無 id）或更新（有 id）一筆資料後重新載入；original 用來偵測計畫是否已被其他視窗修改。
async function write(table,payload,id,original){await request('/data/'+table+(id?'/'+id:''),{...payload,...(original!==undefined?{original_content:original}:{})},id?'PATCH':'POST');await load()}
// 刪除一筆資料後重新載入。
async function remove(table,id){await request('/data/'+table+'/'+id,undefined,'DELETE');await load()}
// 讀取計畫的項目。edit=true 時載入到計畫編輯頁；否則顯示在學習日曆。
// 已儲存的計畫直接讀取 plan_items，尚未儲存的則請後端解析文字。
async function parse(p,edit=false){let r=p.id?await request(`/plans/${p.id}/items`,undefined,'GET'):await api('/plans/parse',{content:p.content,week_start:p.week_start});if(edit){SI(p.chat_snapshot_id||null);AW(r.availability_windows??null);DS(r.daily_starts||{});W(r.items);F(r.items.filter(x=>x.kind==='blocked'||x.kind==='todo'));N(r.notes);T(p.week_start);I(p);P('AI Study Plan')}else{calendarSnapshot.current=p;C(r.items);CN(r.notes||'');CS(p.week_start)}}
// 儲存學習回饋，並直接更新畫面中的那筆學習紀錄。
async function saveFeedback(logId,payload){
 const saved=await request(`/study-logs/${logId}/feedback`,payload,'PATCH');
 D(current=>({...current,study_logs:current.study_logs.map(l=>l.id===saved.id?saved:l)}));
 return saved;
}
// 在日曆中已完成的讀書項目下方顯示對應學習紀錄的回饋表單。
function feedbackForItem(item){const log=data.study_logs.find(l=>l.plan_item_id===item.plan_item_id);return log?<LearningFeedback key={log.id} log={log} onSave={saveFeedback}/>:<p>此項目尚無對應紀錄，請至學習紀錄管理確認。</p>}
// 從已儲存計畫接續原始 AI 對話；若會覆蓋目前的對話或草稿，先請使用者確認。
async function resumeConversation(planId,snapshot){
  return act(async()=>{
    const current=await request('/planning-chat?week_start='+encodeURIComponent(snapshot.week_start),undefined,'GET');
    if((current.messages.length||editing||rows.some(r=>r.subject.trim()))&&!window.confirm(`接續 ${snapshot.week_start} 的原始對話？這會取代該週目前的規劃對話與編輯區草稿、時間設定。已儲存的計畫及原始對話快照會保留。`))return;
    const resumed=await request(`/plans/${planId}/conversation/resume`,{revision:current.revision});
    T(resumed.week_start);F(resumed.fixed_items);DS(resumed.daily_starts);AW(null);I(null);SI(null);W([{...blank(),date:resumed.week_start}]);N('');P('AI 規劃對話');
    M('已接續原始對話，可以繼續提出調整。產生並匯入新草稿後，請另存為新計畫。');
  });
}
// 日曆顯示的計畫：最近一次「顯示於日曆」的計畫，沒有則取最新建立的。
const latest=data.plans.filter(p=>p.selected_at).sort((a,b)=>b.selected_at.localeCompare(a.selected_at)||b.id-a.id)[0]||data.plans[0];
// 在日曆中勾選或取消單一讀書項目的完成狀態。
// 若日曆顯示的版本與最新計畫不一致就先拒絕；失敗時重新載入資料，避免畫面與資料庫不同步。
async function completeCalendarItem(itemIndex,completed){
  if(!latest)throw new Error('請先選擇計畫');
  if(calendarSnapshot.current?.id!==latest.id||calendarSnapshot.current?.content!==latest.content)throw new Error('計畫正在更新，請稍候再勾選。');
  try{
    const itemId=calendar[itemIndex]?.plan_item_id;
    if(!itemId)throw new Error('請重新讀取計畫後再勾選。');
    const result=await request(`/plan-items/${itemId}/completion`,{completed,original_content:latest.content},'PATCH');
    D(current=>({...current,plans:current.plans.map(p=>p.id===result.plan.id?result.plan:p),study_logs:result.study_logs}));
    calendarSnapshot.current=result.plan;C(result.items);
  }catch(error){try{await load()}catch{}throw error}
}

// 在日曆中一次將多個讀書項目標記為完成。
async function completeCalendarItems(itemIds){
  if(!latest)throw new Error('請先選擇計畫');
  if(calendarSnapshot.current?.id!==latest.id||calendarSnapshot.current?.content!==latest.content)throw new Error('計畫正在更新，請稍候再選取。');
  try{
    const result=await request(`/plans/${latest.id}/items/completion`,{item_ids:itemIds,original_content:latest.content},'PATCH');
    D(current=>({...current,plans:current.plans.map(p=>p.id===result.plan.id?result.plan:p),study_logs:result.study_logs}));
    calendarSnapshot.current=result.plan;C(result.items);
  }catch(error){try{await load()}catch{}throw error}
}

// 顯示的計畫有變動時，重新讀取日曆項目。
useEffect(()=>{if(session&&latest)parse(latest).catch(e=>E(e.message));else C([])},[latest?.id,latest?.content,session?.user.id]);
if(!ready)return <main>載入中…</main>;
// 網址帶有重設 token 或使用者點了「忘記密碼」時，顯示密碼重設畫面。
if(resetToken||forgotPassword)return <PasswordRecovery token={resetToken} request={request} onReset={()=>S(null)} onBack={()=>{RT('');FP(false);Q(false);E('');M('')}}/>;
// 尚未登入：顯示登入／註冊表單。
if(!session)return <main className="login"><img src="/logo.png?v=20261110" alt="LearnPilot 學習導航"/><h1>讓每一次學習都有方向</h1><p>規劃、記錄、回顧，建立自己的學習節奏。</p><form onSubmit={e=>{e.preventDefault();let f=new FormData(e.currentTarget);act(async()=>{S(await request(register?'/auth/register':'/auth/login',{email:f.get('email'),password:f.get('password'),display_name:f.get('name')||''}))},register?'註冊成功':'')}}>{register&&<label>顯示名稱<input name="name" required maxLength="50"/></label>}<label>Email<input name="email" type="email" required autoComplete="email"/></label><label>密碼<input name="password" type="password" minLength="6" required autoComplete={register?'new-password':'current-password'}/></label><button disabled={busy}>{register?'註冊':'登入'}</button></form><button className="ghost" onClick={()=>Q(!register)}>{register?'已有帳號？登入':'建立新帳號'}</button>{!register&&<button className="ghost" onClick={()=>FP(true)}>忘記密碼？</button>}{error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status">{message}</p>}</main>;
// goals：每科只保留最新目標；week/weekEnd：本週範圍；logs：本週學習紀錄；weeklyGoals：本週仍有效的目標。
let goals=data.goals.filter((g,i,a)=>a.findIndex(x=>x.subject===g.subject)===i),{start:week,end:weekEnd}=weekRange(currentDate);let logs=data.study_logs.filter(l=>l.study_date>=week&&l.study_date<=weekEnd),weeklyGoals=currentWeekGoals(data.goals,currentDate);
// 已登入的主畫面：左側選單與帳號資訊，右側依 page 顯示對應頁面。
return <div className="shell"><aside><img src="/logo.png?v=20261110" alt="LearnPilot 學習導航"/><small>你的個人學習導航</small><nav>{['我的學習日曆','AI 語音助理','本週目標進度','學習紀錄管理','AI 規劃對話','AI Study Plan','學習報告','個人資料'].map(x=><button key={x} className={page===x?'active':'ghost'} onClick={()=>{P(x);M('');E('')}}>{x}</button>)}</nav><div className="account">{session.user.user_metadata?.display_name||session.user.email}<button className="ghost" onClick={()=>act(async()=>{await request('/auth/logout');S(null);D({goals:[],study_logs:[],plans:[],reports:[]});W([blank()]);I(null);C([]);SI(null);N('');AW(null);DS({});F([])})}>登出</button></div></aside><main><header><span>LEARNPILOT / 學習工作台</span><h1>{page}</h1><DailyEncouragement/></header>{error&&<div className="error" role="alert">{error}</div>}{message&&<div className="success" role="status">{message}</div>}{busy&&<p role="status">處理中…</p>}
{/* AI 規劃對話頁：草稿匯入後切換到計畫編輯頁。 */}
{/* AI 語音助理頁：用說的調整目前顯示於日曆的計畫，修改後直接更新日曆。 */}
{page==='AI 語音助理'&&<VoiceAssistant request={request} plan={latest} rows={calendar} onUpdated={(plan,items)=>{D(current=>({...current,plans:current.plans.map(p=>p.id===plan.id?plan:p)}));calendarSnapshot.current=plan;C(items)}}/>}
{page==='AI 規劃對話'&&<PlanningChat onSave={draft=>act(async()=>{const p=await api('/plans/serialize',{week_start:draft.week_start,items:draft.items,notes:draft.notes,daily_starts:draft.daily_starts,availability_windows:draft.availability_windows});await write('plans',{...p,selected_at:new Date().toISOString(),chat_snapshot_id:draft.chat_snapshot_id||null});I(null);SI(null);P('我的學習日曆')},'已依對話儲存新計畫並顯示於日曆；可到「AI 語音助理」用說的繼續調整。')} request={request} userId={session.user.id} start={start} setStart={value=>{if(value!==start)I(null);T(value)}} fixed={fixed} setFixed={F} dailyStarts={dailyStarts} onImport={draft=>{I(null);SI(draft.chat_snapshot_id||null);W(draft.items.filter(r=>r.kind==='study'));F(draft.fixed_items);DS(draft.daily_starts);AW(draft.availability_windows);N(draft.notes);P('AI Study Plan');M('已匯入對話草稿並保留原始對話，請確認後另存為新計畫。')}}/>}
{/* 倒數計時器常駐在每一頁；學習報告頁。 */}
<StudyClock key={session.user.id} userId={session.user.id} rows={calendar} controller={timerControl}/>{page==='學習報告'&&<><Reports request={request} logs={data.study_logs} goals={goals} busy={busy} onSave={payload=>act(async()=>{await request('/reports',payload);await load()},'報告已儲存，可於個人資料及學習報告頁查找。')}/><SavedReports reports={data.reports}/></>}
{/* 本週目標進度頁：本週統計、各科進度與設定新目標。 */}
{page==='本週目標進度'&&<><div className="metrics"><article><small>本週學習時間</small><strong>{(logs.reduce((s,l)=>s+l.minutes,0)/60).toFixed(1)} 小時</strong></article><article><small>本週紀錄</small><strong>{logs.length} 筆</strong></article></div><section><h2>每週目標</h2><p><small>{week} ～ {weekEnd}；進度只計算本週學習紀錄；尚未到截止日的目標持續顯示，過期後自動隱藏。</small></p>{weeklyGoals.length===0&&<p>本週目前沒有尚未過期的學習目標，可於下方設定。</p>}{weeklyGoals.map(g=>{let done=logs.filter(l=>l.subject===g.subject).reduce((s,l)=>s+l.minutes,0)/60;return <article key={g.id}><h3>{g.subject}</h3><GoalProgress done={done} goal={g.weekly_hours} subject={g.subject} user={session.user}/><p>{done.toFixed(1)} / {g.weekly_hours} 小時{g.target_score!=null&&` · 目標分數 ${g.target_score}`}{g.target_date&&` · ${g.target_date}（${Math.ceil((new Date(g.target_date+'T00:00:00')-new Date(currentDate+'T00:00:00'))/86400000)>=0?'剩餘 '+Math.ceil((new Date(g.target_date+'T00:00:00')-new Date(currentDate+'T00:00:00'))/86400000)+' 天':'已到期'}）`}</p></article>})}</section><section><h2>設定學習目標</h2><form onSubmit={e=>{e.preventDefault();let el=e.currentTarget,f=new FormData(el);act(async()=>{await write('goals',{subject:f.get('subject').trim(),weekly_hours:Number(f.get('hours')),target_score:f.get('score')?Number(f.get('score')):null,target_date:f.get('date')||null});el.reset()},'設定成功')}}><div className="grid"><label>科目<input name="subject" required/></label><label>每週時數<input type="number" name="hours" min="0.5" step="0.5" required/></label><label>目標分數<input type="number" name="score" min="0"/></label><label>目標日期<input type="date" name="date"/></label></div><button disabled={busy}>儲存設定</button></form></section></>}
{/* 學習紀錄管理頁：新增、篩選、修改、刪除紀錄與填寫回饋。 */}
{page==='學習紀錄管理'&&<><section><h2>新增學習紀錄</h2><LogForm busy={busy} onSave={p=>act(()=>write('study_logs',p),'新增成功')}/></section><section><h2>歷史紀錄</h2><StudyLogHistory user={session.user} logs={data.study_logs} renderLog={l=><details key={l.id}><summary>{l.study_date} · {l.subject} · {l.minutes} 分鐘</summary><LearningFeedback log={l} onSave={saveFeedback}/><LogForm key={`${l.id}-${l.minutes}`} log={l} busy={busy} onSave={p=>act(()=>write('study_logs',p,l.id),'修改成功')}/><button disabled={busy} className="danger" onClick={()=>{if(confirm('確定刪除這筆紀錄？'))act(()=>remove('study_logs',l.id),'刪除成功')}}>刪除紀錄</button></details>}/></section></>}
{/* 計畫編輯頁：每日開始時間、固定事項、產生建議計畫、逐項編輯、儲存，以及已儲存計畫清單。 */}
{page==='AI Study Plan'&&<><section><h2>{editing?`編輯已儲存計畫 · ${editing.plan_number}`:'建立下一週計畫（儲存後取得編號）'}</h2><label>計畫週起始日<input type="date" value={start} onChange={e=>T(e.target.value)} required/></label><div className="daily-starts"><h3>每日讀書開始時間</h3><p>可分別設定一週七天；產生建議時安排在當日開始時間至 22:00。儲存時，較早的讀書項目會順延，固定待辦與保留空白維持原時間。</p><div className="daily-start-grid">{Array.from({length:7},(_,i)=>{const d=new Date(start+'T00:00:00');d.setDate(d.getDate()+i);const key=String((d.getDay()+6)%7);return <label key={key}>{days[Number(key)]}<small>{iso(d)}</small><input aria-label={days[Number(key)]+'讀書開始時間'} type="time" max="21:59" value={dailyStarts[key]||'08:00'} onChange={e=>{if(e.target.value)DS({...dailyStarts,[key]:e.target.value})}}/></label>})}</div><button className="ghost" disabled={busy} onClick={()=>{const all=Object.fromEntries(Array.from({length:7},(_,i)=>[String(i),dailyStarts[String(i)]||'08:00']));DS(all);W(rows.map(r=>!r.kind||r.kind==='study'?{...r,start_time:all[String((new Date(r.date+'T00:00:00').getDay()+6)%7)]}:r));M('已套用每日開始時間；儲存後依序排列科目並避開固定事項。')}}>套用至現有讀書項目</button></div>{availability!==null&&<div className="chat-editor-limits"><h3>對話確認的讀書時段</h3><p>儲存時只在以下時段安排讀書，保留空白與固定待辦維持原設定。</p><div className="chat-window-list">{availability.map((w,i)=><span key={i}>{w.date} {w.start_time}–{w.end_time}</span>)}</div><button className="ghost" onClick={()=>AW(null)}>解除對話時段限制</button></div>}<div className="actions"><button className="ghost" onClick={()=>P('AI 規劃對話')}>先透過 AI 對話釐清讀書安排</button></div><Reservations items={fixed} setItems={F} start={start}/><div className="actions"><button disabled={busy} onClick={()=>act(async()=>{let r=await api('/plans/generate',{week_start:start,fixed_items:fixed,daily_starts:dailyStarts});AW(null);W(r.items);N(r.notes);I(null);SI(null);M(r.warning||`已產生${r.source}，請確認後儲存。`)})}>產生建議計畫</button><button className="ghost" disabled={busy} onClick={()=>{I(null);SI(null);W([blank()]);AW(null);DS({});F([]);N('');T(monday(true))}}>手動新建</button></div>{[...new Set(rows.map(r=>r.date))].sort().map(day=><div className="plan-editor-day" key={day}><h3>{day||'日期未設定'} · 學習安排</h3>{rows.map((r,i)=>r.date===day&&<div className="planrow" key={i}>{[['date','日期','date'],['start_time','開始時間','time'],['subject','科目／事項','text'],['minutes','分鐘','number'],['content','計畫詳細內容','text']].map(([k,label,type])=><label key={k} className={'plan-field-'+k}>{label}{k==='content'?<textarea value={r[k]} onChange={e=>W(rows.map((x,j)=>j===i?{...x,content:e.target.value}:x))}/>:<input type={type} min={type==='number'?0:undefined} max={type==='number'?1440:undefined} value={r[k]} onChange={e=>W(rows.map((x,j)=>j===i?{...x,[k]:type==='number'?e.target.valueAsNumber:e.target.value}:x))}/>}</label>)}{(!r.kind||r.kind==='study')&&<small className="slot-hint">此時段可用上限 {slotLimit(r)} 分鐘；超出或與其他科目重疊時，儲存後自動順延</small>}<button className="ghost" onClick={()=>W(rows.filter((_,j)=>i!==j))}>移除</button></div>)}</div>)}<button className="ghost" onClick={()=>W([...rows,{...blank(),date:start,start_time:dailyStarts[String((new Date(start+'T00:00:00').getDay()+6)%7)]||'08:00'}])}>＋新增項目</button><label>分析與調整建議<textarea value={notes} onChange={e=>N(e.target.value)}/></label><button disabled={busy} onClick={()=>act(async()=>{let p=await api('/plans/serialize',{week_start:start,items:[...rows.filter(r=>!r.kind||r.kind==='study'),...fixed],notes,daily_starts:dailyStarts,availability_windows:availability});await write('plans',{...p,selected_at:new Date().toISOString(),chat_snapshot_id:chatSnapshotId},editing?.id,editing?.content);I(null);P('我的學習日曆')},'計畫儲存成功')}>儲存計畫並查看日曆</button></section><section><h2>已儲存計畫</h2>{data.plans.map(p=><article key={p.id}><h3>{p.plan_number} · {p.week_start} {latest?.id===p.id?'· 目前顯示':''}</h3><div className="actions"><button disabled={busy} onClick={()=>act(()=>parse(p,true))}>編輯</button><button disabled={busy} className="ghost" onClick={()=>act(()=>write('plans',{selected_at:new Date().toISOString()},p.id),'已設為顯示計畫')}>顯示於日曆</button><button disabled={busy} className="danger" onClick={()=>{if(confirm('確定刪除這份計畫？'))act(()=>remove('plans',p.id),'刪除成功')}}>刪除</button></div><PlanConversation planId={p.id} request={request} onContinue={resumeConversation} continuationBusy={busy}/></article>)}</section></>}
{/* 學習日曆頁：顯示目前選用計畫的週曆、原始文字與來源對話。 */}
{page==='我的學習日曆'&&<section><h2>{latest?`${latest.plan_number} · ${calendarStart} 學習計畫`:'尚未建立計畫'}</h2>{latest&&<><Calendar key={latest.id} rows={calendar} start={calendarStart} onComplete={completeCalendarItem} onBulkComplete={completeCalendarItems} renderFeedback={feedbackForItem} onStart={r=>timerControl.current?.(r)}/><details className="plan-text-details"><summary>查看原始文字</summary><div className="plan-reading"><h3>每日學習計畫</h3><DailyPlan rows={calendar} notes={calendarNotes}/></div></details><PlanConversation key={`conversation-${latest.id}`} planId={latest.id} request={request} onContinue={resumeConversation} continuationBusy={busy}/><button disabled={busy} onClick={()=>act(()=>parse(latest,true))}>編輯這份計畫</button></>}</section>}
{/* 個人資料頁：顯示名稱、大頭照（限 1 MB 內的 PNG/JPEG/WebP）與個人資料總覽。 */}
{page==='個人資料'&&<><section><h2>個人資料</h2>{session.user.user_metadata?.profile_photo&&<img className="avatar" src={session.user.user_metadata.profile_photo}/>}<p>{session.user.email}</p><form onSubmit={e=>{e.preventDefault();let f=new FormData(e.currentTarget);act(async()=>{let metadata={display_name:f.get('name').trim()},file=f.get('photo');if(file?.size){if(file.size>1024*1024)throw new Error('請選擇 1 MB 以下的照片');if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('請使用 PNG、JPEG 或 WebP');metadata.profile_photo=await new Promise((resolve,reject)=>{let r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file)})}S(await request('/auth/profile',metadata,'PATCH'))},'設定成功')}}><label>顯示名稱<input name="name" defaultValue={session.user.user_metadata?.display_name||''} required maxLength="50"/></label><label>照片<input name="photo" type="file" accept="image/png,image/jpeg,image/webp"/></label><button disabled={busy}>儲存個人資料</button></form></section><PersonalArchive key={session.user.id} user={session.user} plans={data.plans} logs={data.study_logs} reports={data.reports} request={request} busy={busy} selectedPlanId={latest?.id} onContinue={resumeConversation} onEdit={p=>act(()=>parse(p,true))} onShow={p=>act(async()=>{await write('plans',{selected_at:new Date().toISOString()},p.id);P('我的學習日曆')},'已設為顯示計畫')} onDelete={p=>{if(confirm(`確定刪除 ${p.plan_number} 這份計畫？已產生的學習紀錄會保留。`))act(()=>remove('plans',p.id),'計畫已刪除')}}/></>}
</main></div>}
// 學習紀錄表單；傳入 log 時為修改模式，否則為新增。
function LogForm({log,busy,onSave}){return <form onSubmit={e=>{e.preventDefault();let f=new FormData(e.currentTarget);onSave({study_date:f.get('date'),subject:f.get('subject').trim(),minutes:Number(f.get('minutes')),note:f.get('note')})}}><div className="grid"><label>日期<input name="date" type="date" defaultValue={log?.study_date||today()} required/></label><label>科目<input name="subject" defaultValue={log?.subject||''} required/></label><label>學習分鐘<input name="minutes" type="number" min="0" max="1440" step="1" defaultValue={log?.minutes??30} required/></label><label>筆記<input name="note" defaultValue={log?.note||''}/></label></div><button disabled={busy}>{log?'儲存修改':'新增紀錄'}</button></form>}
createRoot(document.getElementById('root')).render(<App/>);
