/**
 * 學習報告圖表：依報告快照繪製各科時間、計畫完成率、預計與實際時間、理解程度分布與理解變化。
 */
import React from 'react';
import {understandingLabels} from './LearningFeedback.jsx';
// 轉成非負數；無效值視為 0。
const number=value=>Number.isFinite(Number(value))?Math.max(0,Number(value)):0;
const format=value=>new Intl.NumberFormat('zh-TW',{maximumFractionDigits:1}).format(number(value));
// 水平長條圖的一列。
function Bar({label,value,max,color='green',unit='分鐘'}){
 return <div className="report-bar"><div className="report-bar-caption"><span>{label}</span><strong>{format(value)} {unit}</strong></div><div className="report-bar-track" aria-hidden="true"><span className={'report-bar-fill '+color} style={{width:`${max>0?Math.min(100,number(value)/max*100):0}%`}}/></div></div>
}
// snapshot 無法解析時，只顯示文字報告。
export default function ReportCharts({report}){
 let snapshot;
 try{snapshot=typeof report.snapshot==='string'?JSON.parse(report.snapshot):report.snapshot;if(!snapshot||!Array.isArray(snapshot.logs))throw Error()}
 catch{return <><p className="error" role="alert">這份報告的圖表資料無法讀取，仍可展開文字報告查看。</p><details><summary>查看完整文字報告與建議</summary><pre>{report.content}</pre></details></>}
 const logs=snapshot.logs,goals=snapshot.goals||[],metrics=snapshot.effectiveness;
 const total=logs.reduce((sum,l)=>sum+number(l.minutes),0);
 const subjects=[...new Set([...logs.map(l=>l.subject),...goals.map(g=>g.subject)])];
 // 各科紀錄分鐘與本期目標分鐘（月報目標 = 每週目標 × 當月天數 / 7）。
 const rows=subjects.map(subject=>({subject,minutes:logs.filter(l=>l.subject===subject).reduce((sum,l)=>sum+number(l.minutes),0),target:number(goals.find(g=>g.subject===subject)?.weekly_hours)*60*(report.mode==='month'?number(report.period_end?.slice(8,10))/7:1)}));
 const maximum=Math.max(1,...rows.flatMap(r=>[r.minutes,r.target]));
 const due=number(metrics?.due_items),done=Math.min(due,number(metrics?.completed_items)),percent=due?Math.round(done/due*100):0;
 const levels=Object.entries(understandingLabels).map(([key,label])=>({label,count:number(metrics?.understanding_distribution?.[key])}));
 if(metrics)levels.push({label:'尚未評估',count:number(metrics.unrated_records)});
 const ratings=levels.reduce((sum,l)=>sum+l.count,0);
 const compared=number(metrics?.comparison_records),planned=number(metrics?.planned_minutes),actual=number(metrics?.actual_minutes);
 const trends=metrics?.trends||[];
 // 沿用預計時間與來源未確認的紀錄數，顯示在資料說明中。
 const estimated=logs.filter(l=>l.time_source==='planned').length,unknown=logs.filter(l=>!l.time_source||l.time_source==='legacy').length;
 return <div className="report-dashboard" aria-label="學習時間與學習成效圖表">
  <div className="report-overview"><div><small>本期學習時間</small><strong>{format(total/60)} <span>小時</span></strong><small>{format(total)} 分鐘</small></div><div><small>學習紀錄</small><strong>{logs.length} <span>筆</span></strong></div><div><small>學習天數</small><strong>{new Set(logs.map(l=>l.study_date)).size} <span>天</span></strong></div></div>
  <p className="report-data-note">時間包含已填寫與沿用預計時間；{estimated} 筆沿用預計、{unknown} 筆來源未確認。未填實際時間不代表實際投入為零。</p>
  <div className="report-chart-grid">
   <article className="report-chart"><h3>各科學習時間</h3><p className="report-chart-help">比較紀錄時間與本期目標，單位：分鐘。</p><div className="report-chart-legend"><span><i className="green"/>紀錄時間</span><span><i className="muted"/>目標時間</span></div>{!rows.length?<p>本期尚無學習紀錄或目標。</p>:rows.map(r=><div className="report-subject" key={r.subject}><h4>{r.subject}</h4><Bar label="紀錄" value={r.minutes} max={maximum}/>{r.target>0?<Bar label="目標" value={r.target} max={maximum} color="muted"/>:<small>尚未設定目標</small>}</div>)}</article>
   <article className="report-chart"><h3>讀書計畫完成率</h3>{!metrics?<p>這份舊報告未保存計畫完成率資料。</p>:!due?<p>本期尚無應完成的讀書項目，暫不計算完成率。</p>:<><div className="report-donut-layout"><div className="report-donut" role="img" aria-label={`計畫完成率 ${percent}%，已完成 ${done} 項，尚未完成 ${due-done} 項`} style={{background:`conic-gradient(#277b68 0% ${percent}%, #e4ece7 ${percent}% 100%)`}}><div><strong>{percent}%</strong><span>已完成</span></div></div><ul className="report-completion-counts"><li>已完成 <strong>{done} 項</strong></li><li>尚未完成 <strong>{due-done} 項</strong></li><li>應完成 <strong>{due} 項</strong></li></ul></div><p className="report-chart-help">各週目前選用的計畫版本，截至今天或報告期間截止日；未到日期的項目不列入。</p></>}</article>
   <article className="report-chart"><h3>預計與實際時間</h3>{!metrics?<p>這份舊報告未保存時間比較資料。</p>:!compared?<p>尚無同時具有預計與實際時間的紀錄。完成後填寫實際分鐘，就能在這裡比較。</p>:<><p className="report-chart-help">只比較已填實際時間、且保留原預計時間的 {compared} 筆紀錄。</p><Bar label="原預計" value={planned} max={Math.max(planned,actual,1)} color="muted"/><Bar label="實際填寫" value={actual} max={Math.max(planned,actual,1)}/><p className="report-time-difference">{actual===planned?'與預計時間相同':`比預計${actual>planned?'多':'少'} ${format(Math.abs(actual-planned))} 分鐘`}</p></>}</article>
   <article className="report-chart"><h3>理解程度分布</h3>{!metrics?<p>這份舊報告未保存理解程度資料。</p>:!ratings?<p>本期沒有學習紀錄，填寫學習回饋後即可查看。</p>:<><p className="report-chart-help">每筆紀錄目前的自評；「尚未評估」不代表不理解。</p>{levels.map((l,i)=><Bar key={l.label} label={l.label} value={l.count} max={Math.max(1,...levels.map(x=>x.count))} color={i===4?'muted':'green'} unit="筆"/>)}</>}</article>
  </div>
  <article className="report-chart"><h3>同主題理解變化</h3>{!trends.length?<p>尚無足夠的跨日同科目、同主題回饋，暫不判斷變化。</p>:trends.map(t=><div className="report-trend" key={`${t.subject}-${t.topic}`}><h4>{t.subject} · {t.topic}</h4><div className="report-trend-values"><span><small>本期首次</small>{understandingLabels[t.first]||'未評估'}</span><b aria-hidden="true">→</b><span><small>本期最近</small>{understandingLabels[t.last]||'未評估'}</span></div></div>)}</article>
  <p className="report-data-note">理解程度屬於學生自評，不等同測驗成績；完成率與學習時間也不直接代表已經學會。</p>
  <details className="report-text-details"><summary>查看完整文字報告與建議</summary><pre>{report.content}</pre></details>
 </div>
}
