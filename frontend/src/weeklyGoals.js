/**
 * 每週目標相關的日期工具。
 */
// 回傳指定日期所在週的週一與週日（YYYY-MM-DD）。
// 日期採用瀏覽器本地時區，與學習日曆一致。
export function weekRange(day){
 const start=new Date(day+'T00:00:00');start.setDate(start.getDate()-(start.getDay()+6)%7);
 const end=new Date(start);end.setDate(end.getDate()+6);
 const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
 return {start:iso(start),end:iso(end)};
}
// 取出在指定日期仍有效的目標：每科只取最新設定，並排除目標日期已過的。
export function currentWeekGoals(goals,day){
 // 目標日期是截止日，不是目標開始的那一週。
 // 同一科目以最新的設定取代舊設定。
 return [...goals].sort((a,b)=>b.id-a.id)
   .filter((g,i,a)=>a.findIndex(x=>x.subject===g.subject)===i)
   .filter(g=>!g.target_date||g.target_date>=day);
}
