"""忘記密碼與重設密碼。

流程：使用者申請 → 產生一次性 token（只存雜湊，30 分鐘有效）→ 透過 Resend 寄出重設連結
→ 使用者開啟連結設定新密碼 → 清除該帳號所有登入 session 與重設 token。
為了不洩漏帳號是否存在，無論 Email 是否註冊，回應內容都完全相同。
"""
import hashlib
import logging
import os
import secrets
import time
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from pydantic import BaseModel, Field

import database

router = APIRouter()
logger = logging.getLogger('uvicorn.error.password_reset')
# 申請重設後一律回傳的固定訊息。
NOTICE = '申請已收到。若此 Email 已註冊，我們將嘗試寄出重設連結；請檢查收件匣與垃圾郵件。若未收到，請等 60 秒後重試或聯絡管理者。'


# 申請重設密碼的請求。
class ForgotPassword(BaseModel):
    email: str = Field(min_length=3, max_length=254)


# 以重設 token 設定新密碼的請求。
class ResetPassword(BaseModel):
    token: str = Field(min_length=32, max_length=256)
    password: str = Field(min_length=6, max_length=256)


# 讀取寄信設定（Resend 金鑰、寄件者、重設頁網址）。網址必須是 https，
# 只有 localhost 允許 http，且不可帶帳密或 #片段；設定不完整時回 503。
def mail_settings():
    key = os.getenv('RESEND_API_KEY', '').strip()
    sender = os.getenv('RESET_EMAIL_FROM', '').strip()
    url = os.getenv('PASSWORD_RESET_URL', '').strip()
    parsed = urlsplit(url)
    local = parsed.hostname in ('localhost', '127.0.0.1')
    if not key or not sender or not parsed.hostname or parsed.fragment or parsed.username or parsed.password or (parsed.scheme != 'https' and not (local and parsed.scheme == 'http')):
        raise HTTPException(503, '密碼重設寄信服務尚未設定，請聯絡管理者。')
    return key, sender, url


# 透過 Resend 寄出重設密碼信，成功回傳 True。
# 失敗時依錯誤類型記錄固定的處理建議（不記錄服務商回應內容），並回傳 False。
def deliver_reset(email, token, settings):
    key, sender, url = settings
    # token 放在網址 # 之後：瀏覽器不會把這段送到伺服器，也不會出現在 Referer 標頭中。
    link = f'{url}#reset_token={token}'
    try:
        with httpx.Client(timeout=15) as client:
            response = client.post('https://api.resend.com/emails', headers={'Authorization': f'Bearer {key}'}, json={
                'from': sender, 'to': [email], 'subject': 'LearnPilot 重設密碼',
                'text': f'請開啟以下連結設定新密碼（30 分鐘內有效，僅能使用一次）：\n{link}\n\n若你未提出此要求，請忽略此信。'
            })
            response.raise_for_status()
        logger.info('MAIL_ACCEPTED: Resend 已接受重設信，請至 Resend Emails 確認送達狀態。')
        return True
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        try:
            body = exc.response.json()
            message = str(body.get('message', '')).lower() if isinstance(body, dict) else ''
        except ValueError:
            message = ''
        if 'testing emails' in message or 'own email address' in message:
            reason = 'MAIL_TEST_RECIPIENT: 測試寄件網域只能寄給 Resend 帳號 Email；其他收件人需驗證自有網域。'
        elif 'domain is not verified' in message or 'verify a domain' in message:
            reason = 'MAIL_SENDER_DOMAIN: 請在 Resend 驗證寄件網域並檢查 RESET_EMAIL_FROM。'
        elif status == 401:
            reason = 'MAIL_AUTH: 請檢查 RESEND_API_KEY 是否有效，設定後重新啟動後端。'
        elif status == 403:
            reason = 'MAIL_PERMISSION: 請檢查金鑰寄信權限、寄件網域及測試收件人限制。'
        elif status == 429:
            reason = 'MAIL_LIMIT: 寄信額度或頻率受限，請查看 Resend 用量後稍候重試。'
        else:
            reason = 'MAIL_REJECTED: 寄信服務拒絕請求，請到 Resend Logs 查看原因。'
        # 只記錄固定的處理建議：服務商的錯誤內容可能夾帶金鑰或個人資料。
        logger.warning('%s HTTP %s', reason, status)
        return False
    except httpx.HTTPError:
        logger.warning('MAIL_CONNECTION: 無法連線到 Resend，請檢查網路、防火牆與 TLS 憑證。')
        return False


# 寄信失敗時刪除剛建立的重設 token，避免留下無法使用的記錄。
def deliver_and_cleanup(email, token, settings):
    if not deliver_reset(email, token, settings):
        with database.connect() as c:
            c.execute('DELETE FROM password_resets WHERE token_hash=?', (database.token_hash(token),))


# 申請重設密碼：
# - 同一 Email 60 秒內、同一連線來源 10 秒內只受理一次（記錄存在資料庫，重啟也有效）。
# - 帳號存在才建立 token，並在回應送出後才於背景寄信。
@router.post('/auth/forgot-password')
def forgot_password(p: ForgotPassword, request: Request, background_tasks: BackgroundTasks):
    settings = mail_settings()
    email = p.email.strip().lower()
    if '@' not in email:
        raise HTTPException(422, 'Email 格式有誤')
    now = int(time.time())
    # 使用實際連線來源，而非使用者可偽造的轉送標頭。頻率限制記錄存在資料庫，
    # 多個 worker 或重啟後都有效；不存在的帳號也走相同流程。
    peer = request.client.host if request.client else 'unknown'
    buckets = [('email:' + email, 60), ('peer:' + peer, 10)]
    with database.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        c.execute('DELETE FROM reset_requests WHERE requested<?', (now - 3600,))
        c.execute('DELETE FROM password_resets WHERE expires<=?', (now,))
        for value, interval in buckets:
            bucket = hashlib.sha256(value.encode()).hexdigest()
            row = c.execute('SELECT requested FROM reset_requests WHERE bucket=?', (bucket,)).fetchone()
            if row and row['requested'] > now - interval:
                logger.warning('MAIL_THROTTLED: 重設申請過於頻繁，請等 60 秒後重試。')
                return {'message': NOTICE}
        for value, _ in buckets:
            c.execute('INSERT OR REPLACE INTO reset_requests VALUES(?,?)', (hashlib.sha256(value.encode()).hexdigest(), now))
        user = c.execute('SELECT id FROM users WHERE email=?', (email,)).fetchone()
        token = secrets.token_urlsafe(32)
        digest = database.token_hash(token)
        if user:
            c.execute('INSERT INTO password_resets VALUES(?,?,?)', (digest, user['id'], now + 1800))
    # 回應送出後才寄信，避免寄信耗時的差異透露帳號是否存在。
    if user:
        background_tasks.add_task(deliver_and_cleanup, email, token, settings)
    else:
        logger.warning('MAIL_ACCOUNT_NOT_FOUND: 此重設申請未符合目前資料庫的帳號；不寄送郵件。請確認註冊 Email 及正在使用的資料庫。')
    # 絕不透露帳號是否存在、寄送狀態或重設 token。
    return {'message': NOTICE}


# 以重設 token 設定新密碼；成功後讓該帳號所有裝置登出，並作廢其他重設連結。
@router.post('/auth/reset-password')
def reset_password(p: ResetPassword, response: Response):
    digest = database.token_hash(p.token)
    with database.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT user_id FROM password_resets WHERE token_hash=? AND expires>?', (digest, int(time.time()))).fetchone()
        if not row:
            raise HTTPException(400, '重設連結已失效或已使用，請重新申請。')
        c.execute('UPDATE users SET password_hash=? WHERE id=?', (database.password_hash(p.password), row['user_id']))
        c.execute('DELETE FROM sessions WHERE user_id=?', (row['user_id'],))
        c.execute('DELETE FROM password_resets WHERE user_id=?', (row['user_id'],))
    response.delete_cookie('learnpilot_session', path='/')
    return {'message': '密碼已重設，請使用新密碼登入。'}
