"""LearnPilot 後端 API 進入點。

負責建立 FastAPI 應用程式、設定 CORS、掛載各功能路由（帳號、資料表 CRUD、
AI 對話規劃、密碼重設、學習報告、學習回饋），並提供讀書計畫的解析、序列化、
產生與完成勾選等端點。啟動方式：uvicorn main:app
"""
import os
import json
from datetime import date
from typing import Annotated
import pandas as pd
from dotenv import load_dotenv
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from plan_items import item_rows, decode_plan, timestamp
from learning_context import personal_learning_context, GUIDANCE
from learning_metrics import log_views
from planning import build_rule_based_plan, editable_plan_data, serialize_editable_plan, schedule_available, ensure_study_content, fit_calendar_slots, plan_daily_starts, plan_availability

# 先載入 .env，database 模組讀取 DATABASE_PATH 時才拿得到設定，因此 import 放在這之後。
load_dotenv()
from database import initialize, add_routes, current_user, connect
initialize()
app = FastAPI(title="LearnPilot API")
# 只允許前端來源（預設 Vite 開發伺服器 5173）帶 cookie 呼叫 API。
app.add_middleware(CORSMiddleware, allow_origins=os.getenv("FRONTEND_ORIGINS", "http://localhost:5173").split(","), allow_credentials=True, allow_methods=["POST", "GET", "PATCH", "DELETE"], allow_headers=["Content-Type"])

# 計畫相關端點共用的請求內容：原始計畫文字、週起始日、可編輯項目、備註、
# 固定事項、每日開始時間與可用時段。
class PlanRequest(BaseModel):
    content: str = ""
    week_start: date
    items: list[dict] = []
    notes: str = ""
    fixed_items: list[dict] = []
    daily_starts: dict[str, str] = {}
    availability_windows: list[dict] | None = None

# 單一讀書項目的完成狀態。original_content 用來比對計畫是否已被其他視窗修改（樂觀鎖）。
class CompletionRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    completed: StrictBool
    original_content: str = Field(min_length=1, max_length=500000)

# 一次勾選多個讀書項目為完成；item_ids 必須是正整數，最多 1000 筆。
class BulkCompletionRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    item_ids: list[Annotated[int, Field(strict=True, gt=0)]] = Field(min_length=1, max_length=1000)
    original_content: str = Field(min_length=1, max_length=500000)

# 掛載帳號與通用資料表路由，以及其他功能模組的 router。
add_routes(app)
from chat_planner import router as chat_router
app.include_router(chat_router)
from password_reset import router as password_reset_router
app.include_router(password_reset_router)

from reports import router as reports_router
app.include_router(reports_router)
from feedback import router as feedback_router
app.include_router(feedback_router)
from plan_assistant import router as assistant_router
app.include_router(assistant_router)

# 健康檢查，供啟動腳本確認後端已就緒。
@app.get("/health")
def health():
    return {"ok": True}

# 讀取某份計畫拆解後的項目清單，連同備註、每日開始時間與可用時段。
@app.get('/plans/{plan_id}/items')
def read_plan_items(plan_id: int, user=Depends(current_user)):
    with connect() as c:
        plan = c.execute('SELECT * FROM plans WHERE id=? AND user_id=?', (plan_id, user['id'])).fetchone()
        if not plan:
            raise HTTPException(404, '計畫不存在')
        _, notes, starts, windows = decode_plan(plan)
        return {'items': item_rows(c, plan_id), 'notes': notes, 'daily_starts': starts, 'availability_windows': windows}


# 設定單一讀書項目的完成狀態，並同步學習紀錄：
# - 勾選完成：若尚無紀錄，依預計分鐘自動新增一筆 study_logs（time_source='planned'）。
# - 取消完成：刪除該項目自動產生的學習紀錄。
# finalize=False 時只更新資料不回傳結果，供批次勾選在最後統一重算。
def save_item_completion(c, plan, item_id, p, user, finalize=True):
    if plan['content'] != p.original_content:
        raise HTTPException(409, '計畫已變更，請重新整理後再勾選。')
    item = c.execute('SELECT * FROM plan_items WHERE id=? AND plan_id=?', (item_id, plan['id'])).fetchone()
    if not item:
        raise HTTPException(404, '讀書項目不存在')
    if item['kind'] != 'study':
        raise HTTPException(422, '只有讀書計畫可標記完成。')
    log = c.execute('SELECT id FROM study_logs WHERE plan_item_id=? AND user_id=?', (item_id, user['id'])).fetchone()
    if p.completed and not log:
        minutes = float(item['planned_minutes'])
        if not minutes.is_integer():
            raise HTTPException(422, '學習紀錄須為整數分鐘，請先調整此計畫時數。')
        c.execute('INSERT INTO study_logs(user_id,study_date,subject,minutes,note,plan_item_id,planned_minutes,time_source) VALUES(?,?,?,?,?,?,?,?)',
            (user['id'], item['scheduled_date'], item['subject'], int(minutes),
             ('讀書計畫完成自動紀錄：' + item['content'])[:20000], item_id, minutes, 'planned'))
    elif not p.completed and log:
        c.execute('DELETE FROM study_logs WHERE id=? AND user_id=?', (log['id'], user['id']))
    # 已完成的項目保留原本的完成時間，避免重複勾選時被覆蓋。
    completed_at = (item['completed_at'] or timestamp()) if p.completed else None
    c.execute('UPDATE plan_items SET completed_at=? WHERE id=?', (completed_at, item_id))
    if finalize:
        return completion_result(c, plan, user)


# 依最新項目狀態重新序列化計畫文字並寫回 plans，回傳計畫、項目與學習紀錄給前端更新畫面。
def completion_result(c, plan, user):
    rows = item_rows(c, plan['id'])
    try:
        _, notes, starts, windows = decode_plan(plan)
        _, content = serialize_editable_plan(rows, notes, starts, windows)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    c.execute('UPDATE plans SET content=? WHERE id=?', (content, plan['id']))
    updated = dict(c.execute('SELECT * FROM plans WHERE id=?', (plan['id'],)).fetchone())
    logs = log_views(c,c.execute('SELECT * FROM study_logs WHERE user_id=? ORDER BY id DESC', (user['id'],)).fetchall())
    return {'plan': updated, 'items': rows, 'study_logs': logs}


# 批次將多個讀書項目標記為完成。BEGIN IMMEDIATE 先取得寫入鎖，避免併發勾選互相覆蓋。
@app.patch('/plans/{plan_id}/items/completion')
def complete_items(plan_id: int, p: BulkCompletionRequest, user=Depends(current_user)):
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        plan = c.execute('SELECT * FROM plans WHERE id=? AND user_id=?', (plan_id, user['id'])).fetchone()
        if not plan:
            raise HTTPException(404, '計畫不存在')
        completion = CompletionRequest(completed=True, original_content=p.original_content)
        # dict.fromkeys 可去除重複 id 並保留原順序。
        for item_id in dict.fromkeys(p.item_ids):
            save_item_completion(c, plan, item_id, completion, user, finalize=False)
        return completion_result(c, plan, user)


# 以項目 id 切換單一讀書項目的完成狀態（目前前端使用的版本）。
@app.patch('/plan-items/{item_id}/completion')
def complete_item_by_id(item_id: int, p: CompletionRequest, user=Depends(current_user)):
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        plan = c.execute('SELECT p.* FROM plans p JOIN plan_items i ON i.plan_id=p.id WHERE i.id=? AND p.user_id=?', (item_id, user['id'])).fetchone()
        if not plan:
            raise HTTPException(404, '讀書項目不存在')
        return save_item_completion(c, plan, item_id, p, user)


# 舊版以「項目在計畫中的位置」指定項目的路由，保留給尚未更新的本機前端使用。
@app.patch('/plans/{plan_id}/items/{item_index}/completion')
def complete_item(plan_id: int, item_index: int, p: CompletionRequest, user=Depends(current_user)):
    with connect() as c:
        c.execute('BEGIN IMMEDIATE')
        plan = c.execute('SELECT * FROM plans WHERE id=? AND user_id=?', (plan_id, user['id'])).fetchone()
        if not plan:
            raise HTTPException(404, '計畫不存在')
        if plan['content'] != p.original_content:
            raise HTTPException(409, '計畫已變更，請重新整理後再勾選。')
        item = c.execute('SELECT id FROM plan_items WHERE plan_id=? AND position=?', (plan_id, item_index)).fetchone()
        if not item:
            raise HTTPException(404, '讀書項目不存在')
        return save_item_completion(c, plan, item['id'], p, user)

# 把計畫文字解析成可在行事曆編輯的項目，並套用每日開始時間與可用時段排入時間格。
@app.post("/plans/parse")
async def parse(p: PlanRequest, user=Depends(current_user)):
    try:
        rows, notes = editable_plan_data(p.content, p.week_start)
        daily_starts = plan_daily_starts(p.content)
        windows = plan_availability(p.content)
        return {"items": fit_calendar_slots(rows, daily_starts, windows), "notes": notes, "daily_starts": daily_starts, "availability_windows": windows}
    except ValueError as e:
        raise HTTPException(422, str(e))

# 把前端編輯後的項目轉回計畫文字格式，供儲存。
@app.post("/plans/serialize")
async def serialize(p: PlanRequest, user=Depends(current_user)):
    try:
        start, content = serialize_editable_plan(p.items, p.notes, p.daily_starts, p.availability_windows)
        return {"week_start": start, "content": content}
    except ValueError as e:
        raise HTTPException(422, str(e))

# 產生下一週讀書計畫：
# 1. 讀取目標、學習紀錄與個人學習脈絡；沒有目標就無法規劃。
# 2. 先以規則式規劃作為保底結果；若有設定 AI 金鑰，改請 AI 產生。
# 3. AI 失敗或回傳格式無法解析時，退回規則式規劃並附上警告。
# 4. 補齊讀書內容後，避開固定事項排入可用時間，回報未能安排的分鐘數。
@app.post("/plans/generate")
async def generate(p: PlanRequest, user=Depends(current_user)):
    with connect() as c:
        goals = pd.DataFrame([dict(r) for r in c.execute('SELECT * FROM goals WHERE user_id=? ORDER BY id DESC',(user['id'],))], columns=["subject", "weekly_hours", "target_score", "target_date"])
        logs = pd.DataFrame([dict(r) for r in c.execute('SELECT * FROM study_logs WHERE user_id=? ORDER BY id DESC',(user['id'],))], columns=["study_date", "subject", "minutes", "note"])
        learning = personal_learning_context(c, user['id'], p.week_start)
    if goals.empty:
        raise HTTPException(422, "請先設定至少一個學習目標")
    try:
        # 先用空清單試排一次，只為了提早驗證固定事項與每日開始時間的格式。
        schedule_available([], p.fixed_items, p.week_start, p.daily_starts)
    except ValueError as e:
        raise HTTPException(422, str(e))
    content, source, warning = build_rule_based_plan(goals, logs), "規則式規劃", None
    from ai_service import configuration, ask_ai
    if configuration()['configured']:
        try:
            prompt = f"以繁體中文規劃下一週，分析完成狀況與調整建議。每個時段必須包含具體主題、練習與檢核方式；不要杜撰教材章節。每個排程獨立一行：- 週一：科目｜1.0 小時｜任務。個人學習資料：{json.dumps(learning, ensure_ascii=False)}。只建議學習任務，不含固定事項。"
            content, source = await ask_ai('你是讀書計畫教練。'+GUIDANCE, [{'role':'user','content':prompt}])
        except HTTPException as exc:
            warning = str(exc.detail) + ' 已改用規則式規劃。'
    try:
        rows, notes = editable_plan_data(content, p.week_start)
        if not rows:
            raise ValueError("無有效排程")
    except ValueError:
        content, source = build_rule_based_plan(goals, logs), "規則式規劃"
        rows, notes = editable_plan_data(content, p.week_start)
        warning = "AI 排程格式無法解析，已改用規則式規劃。"
    rows = ensure_study_content(rows, logs)
    rows, unplaced = schedule_available(rows, p.fixed_items, p.week_start, p.daily_starts)
    if unplaced:
        warning = (warning or "") + f" 可用時間不足，尚有 {unplaced:g} 分鐘未安排。"
    return {"content": content, "items": rows, "notes": notes, "source": source, "warning": warning}


# 查詢目前登入者的學習紀錄，可依科目、日期區間與關鍵字（科目、筆記、回饋主題與困難點）篩選。
@app.get('/users/{user_id}/study-logs')
def user_study_logs(user_id: int, subject: str = '', from_date: date | None = None, to_date: date | None = None, q: str = '', user=Depends(current_user)):
    if user_id != user['id']:
        raise HTTPException(403, '只能查詢目前登入帳號的學習紀錄。')
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, '起始日期不可晚於結束日期。')
    clauses, params = ['user_id=?'], [user['id']]
    if subject.strip():
        clauses.append('subject=?'); params.append(subject.strip())
    if from_date:
        clauses.append('study_date>=?'); params.append(str(from_date))
    if to_date:
        clauses.append('study_date<=?'); params.append(str(to_date))
    if q.strip():
        # 跳脫 LIKE 的萬用字元（\ % _），讓使用者輸入的關鍵字只做字面比對。
        term = q.strip().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        clauses.append("(subject LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM learning_feedback f WHERE f.study_log_id=study_logs.id AND (f.topic LIKE ? ESCAPE '\\' OR f.difficulty LIKE ? ESCAPE '\\')))")
        params.extend(['%'+term+'%']*4)
    with connect() as c:
        items = log_views(c,c.execute('SELECT * FROM study_logs WHERE '+ ' AND '.join(clauses)+' ORDER BY study_date DESC,id DESC', params).fetchall())
    return {'user_id': user['id'], 'items': items}
