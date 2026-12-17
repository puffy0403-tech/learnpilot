"""測試：AI 語音助理依對話直接修改已儲存計畫、驗證失敗不套用，以及復原。"""
import pytest
from fastapi.testclient import TestClient

import database
import plan_assistant as assistant
from main import app


@pytest.fixture
def saved_plan(tmp_path, monkeypatch):
    monkeypatch.setattr(database, 'DB_PATH', tmp_path / 'assistant.db')
    database.initialize()
    owner, other = TestClient(app), TestClient(app)
    for client, email in ((owner, 'owner@example.test'), (other, 'other@example.test')):
        assert client.post('/auth/register', json={'email': email, 'password': 'test-password'}).status_code == 200
    items = [
        dict(date='2026-10-19', start_time='08:00', subject='英文', minutes=60, content='閱讀', kind='study'),
        dict(date='2026-10-20', start_time='10:00', subject='統計', minutes=60, content='練習題', kind='study'),
        dict(date='2026-10-19', start_time='12:00', subject='固定待辦', minutes=60, content='午餐', kind='todo'),
    ]
    payload = owner.post('/plans/serialize', json={'week_start': '2026-10-19', 'items': items, 'notes': '保留備註', 'daily_starts': {}}).json()
    plan = owner.post('/data/plans', json={**payload, 'selected_at': '2026-10-19T00:00:00Z'}).json()
    plan_items = owner.get(f"/plans/{plan['id']}/items").json()['items']
    return owner, other, plan, plan_items


def fake_ai(monkeypatch, reply, changes, seen=None):
    async def fake(instructions, messages, output_type=None):
        if seen is not None:
            seen.append((instructions, messages))
        return assistant.AssistantReply(reply=reply, changes=[assistant.Change(**{
            'item_id': None, 'date': None, 'start_time': None, 'minutes': None, 'subject': None, 'content': None, 'kind': None, **c}) for c in changes]), 'Mock AI'
    monkeypatch.setattr(assistant, 'ask_ai', fake)


def ask(client, plan, message, messages=()):
    return client.post(f"/plans/{plan['id']}/assistant", json={'messages': list(messages), 'message': message, 'original_content': plan['content']})


def test_update_add_delete_are_applied_and_saved(saved_plan, monkeypatch):
    owner, _, plan, items = saved_plan
    english = next(r for r in items if r['subject'] == '英文')
    stats = next(r for r in items if r['subject'] == '統計')
    seen = []
    fake_ai(monkeypatch, '好的，英文改到週三晚上七點、九十分鐘，並新增週五的數學。', [
        dict(action='update', item_id=english['plan_item_id'], date='2026-10-21', start_time='19:00', minutes=90),
        dict(action='add', date='2026-10-23', start_time='07:00', minutes=30, subject='數學', content='複習公式'),
        dict(action='delete', item_id=stats['plan_item_id']),
    ], seen)
    r = ask(owner, plan, '把英文改到週三晚上七點讀九十分鐘，統計拿掉，週五早上七點加數學半小時', [{'role': 'assistant', 'content': '想調整什麼？'}])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body['applied'] is True and len(body['changes']) == 3
    assert body['previous_content'] == plan['content']
    # 系統指示帶有項目 id 與本週日期；對話紀錄加上最新一句。
    assert str(english['plan_item_id']) in seen[0][0] and '2026-10-25' in seen[0][0]
    assert seen[0][1][-1]['content'].startswith('把英文')
    saved = owner.get(f"/plans/{plan['id']}/items").json()
    rows = {}
    for r in saved['items']:
        rows.setdefault(r['subject'], r)
    assert '統計' not in rows
    assert rows['英文']['date'] == '2026-10-21' and rows['英文']['start_time'] == '19:00' and rows['英文']['minutes'] == 60
    # 90 分鐘跨過 20:00 的兩小時格子邊界，被拆成兩段；仍保留原項目 id。
    assert sum(r['minutes'] for r in saved['items'] if r['subject'] == '英文') == 90
    assert any(r['plan_item_id'] == english['plan_item_id'] for r in saved['items'])
    # 早於預設開始時間 08:00 的明確時間會放寬當天開始時間，不會被往後移。
    assert rows['數學']['start_time'] == '07:00' and saved['daily_starts']['4'] == '07:00'
    assert '保留備註' in saved['notes']


def test_no_changes_leaves_plan_untouched(saved_plan, monkeypatch):
    owner, _, plan, _ = saved_plan
    fake_ai(monkeypatch, '你想把英文移到哪一天呢？', [])
    r = ask(owner, plan, '英文想換一天')
    assert r.status_code == 200 and r.json()['applied'] is False
    assert owner.get('/data/plans').json()[0]['content'] == plan['content']


def test_invalid_change_is_not_applied(saved_plan, monkeypatch):
    owner, _, plan, items = saved_plan
    fake_ai(monkeypatch, '已改到下週一。', [dict(action='update', item_id=items[0]['plan_item_id'], date='2026-10-26')])
    r = ask(owner, plan, '改到下週一')
    assert r.status_code == 200
    body = r.json()
    assert body['applied'] is False and '不在這份計畫的週次' in body['reply']
    assert owner.get('/data/plans').json()[0]['content'] == plan['content']
    fake_ai(monkeypatch, '已刪除。', [dict(action='delete', item_id=999999)])
    assert ask(owner, plan, '刪掉').json()['applied'] is False


def test_completed_items_are_protected(saved_plan, monkeypatch):
    owner, _, plan, items = saved_plan
    done = owner.patch(f"/plan-items/{items[0]['plan_item_id']}/completion", json={'completed': True, 'original_content': plan['content']}).json()
    plan = done['plan']
    fake_ai(monkeypatch, '已刪除英文。', [dict(action='delete', item_id=items[0]['plan_item_id'])])
    body = ask(owner, plan, '刪掉英文').json()
    assert body['applied'] is False and '已完成' in body['error']


def test_conflicts_and_ownership(saved_plan, monkeypatch):
    owner, other, plan, items = saved_plan
    fake_ai(monkeypatch, '好的。', [])
    assert other.post(f"/plans/{plan['id']}/assistant", json={'message': '嗨', 'original_content': plan['content']}).status_code == 404
    assert owner.post(f"/plans/{plan['id']}/assistant", json={'message': '嗨', 'original_content': 'stale'}).status_code == 409
    assert TestClient(app).post(f"/plans/{plan['id']}/assistant", json={'message': '嗨', 'original_content': plan['content']}).status_code == 401


def test_undo_restores_previous_plan(saved_plan, monkeypatch):
    owner, _, plan, items = saved_plan
    stats = next(r for r in items if r['subject'] == '統計')
    fake_ai(monkeypatch, '已刪除統計。', [dict(action='delete', item_id=stats['plan_item_id'])])
    body = ask(owner, plan, '刪掉統計').json()
    assert body['applied'] is True
    r = owner.post(f"/plans/{plan['id']}/assistant/undo", json={'previous_content': body['previous_content'], 'original_content': body['plan']['content']})
    assert r.status_code == 200, r.text
    subjects = sorted(x['subject'] for x in r.json()['items'])
    assert subjects == sorted(x['subject'] for x in items)
    # 復原時用的是修改後的版本；版本不符就拒絕。
    assert owner.post(f"/plans/{plan['id']}/assistant/undo", json={'previous_content': body['previous_content'], 'original_content': body['plan']['content']}).status_code == 409
