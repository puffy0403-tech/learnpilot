import React, {useState} from 'react';

export default function GoalProgress({done, goal, subject, user}) {
  const [failedPhoto, setFailedPhoto] = useState(null);
  const photo = user.user_metadata?.profile_photo;
  const name = user.user_metadata?.display_name || user.email;
  const actual=Number.isFinite(done)?Math.max(0,done):0;
  const target=Number.isFinite(goal)?Math.max(0,goal):0;
  const scale=Math.max(actual,target)||1;
  const fraction=actual/scale;
  const percent=target>0?Math.round(actual/target*100):0;
  const format=value=>new Intl.NumberFormat('zh-TW',{maximumFractionDigits:1}).format(value);

  return <div className="goal-progress">
    <div className="goal-bar-caption"><span>每週目標</span><strong>{format(target)} 小時</strong></div>
    <div className="goal-target-track" role="img" aria-label={`${subject}每週目標 ${format(target)} 小時`}><span style={{width:`${target/scale*100}%`}}/></div>
    <div className="goal-bar-caption goal-actual-caption"><span>本週進度</span><strong>{format(actual)} 小時</strong></div>
    <div className="goal-progress-lane">
      <div className="goal-progress-person" style={{left: `${fraction * 100}%`}}
        title={`${name} · 已完成 ${percent}%`}>
        {photo && photo !== failedPhoto
          ? <img src={photo} alt={`${name}的個人照片`} onError={() => setFailedPhoto(photo)}/>
          : <svg viewBox="0 0 40 40" role="img" aria-label="預設個人頭像"><circle cx="20" cy="14" r="7"/><path d="M7 36v-3a13 13 0 0 1 26 0v3Z"/></svg>}
      </div>
      <progress max="1" value={fraction} aria-label={`${subject}每週目標進度`}/>
    </div>
    <p className="goal-achievement">{target>0?`達成率 ${percent}%`:'尚未設定有效目標時數'}{target>0&&actual>target?` · 已超過目標 ${format(actual-target)} 小時`:''}</p>
  </div>;
}
