"""Gemini 呼叫的重試與備援模型機制。"""
import asyncio
from ai_diagnostics import failure_message

# 所有候選模型都失敗時拋出，訊息已整理成可讀的中文原因。
class AIGenerationFailure(RuntimeError):
    pass

# 依序嘗試最多兩個候選模型（去除重複與空白）：
# - 逾時或 5xx 等暫時性錯誤：等 2 秒後同模型重試一次。
# - 金鑰、權限或額度錯誤（400/401/403/429）或缺少套件：立刻停止，避免浪費請求。
# - 其他錯誤：改試下一個模型。
# 成功時回傳（回應文字, 使用的模型）。sleep 可注入，方便測試。
async def generate_with_fallback(generate, prompt, models, *, timeout=25, sleep=asyncio.sleep):
    models = list(dict.fromkeys(m.strip() for m in models if m.strip()))[:2]
    failures = []
    for model in models:
        for attempt in range(2):
            try:
                response = await asyncio.wait_for(generate(model=model, contents=prompt), timeout)
                if not response.text or not response.text.strip():
                    raise ValueError('empty')
                return response.text, model
            except Exception as exc:
                code = str(getattr(exc,'code',None) or getattr(exc,'status_code',None))
                transient = isinstance(exc, TimeoutError) or code in ('500','502','503','504')
                if transient and attempt == 0:
                    await sleep(2)
                    continue
                failures.append(f'{model}：{failure_message(exc)}')
                if code in ('400','401','403','429') or isinstance(exc, ImportError):
                    raise AIGenerationFailure('；'.join(failures)) from None
                break
    raise AIGenerationFailure('所有候選模型均未成功。'+'；'.join(failures)) from None
