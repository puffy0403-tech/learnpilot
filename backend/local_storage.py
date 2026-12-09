"""本機資料庫位置的選擇，以及經使用者確認、先備份再進行的資料還原。"""
import os
import sqlite3
from datetime import datetime
from pathlib import Path


# 決定預設的資料庫位置。
def default_database_path(backend_dir, local_appdata=None):
    backend_dir = Path(backend_dir)
    legacy = backend_dir / 'data' / 'learnpilot.db'
    # 已在使用的安裝繼續使用原本 backend/data 下的資料庫；
    # 新下載的 Windows 版本則把資料放在 %LOCALAPPDATA%\LearnPilot，
    # 這樣替換程式碼資料夾時資料不會跟著消失。
    if legacy.is_file():
        return legacy
    appdata = local_appdata if local_appdata is not None else (os.getenv('LOCALAPPDATA') if os.name == 'nt' else None)
    if appdata:
        return Path(appdata) / 'LearnPilot' / 'data' / 'learnpilot.db'
    return legacy


# 以唯讀方式檢查資料庫：完整性檢查通過、具備必要的資料表與欄位，
# 回傳各資料表的筆數；不符合時拋出 ValueError。
def inspect_database(path):
    path = Path(path).resolve(strict=True)
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True) as c:
        if c.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('資料庫檢查未通過，請保留原檔並使用備份。')
        required = {'users': {'id', 'email', 'password_hash', 'metadata'},
                    'goals': {'id', 'user_id', 'subject', 'weekly_hours'},
                    'study_logs': {'id', 'user_id', 'study_date', 'minutes'},
                    'plans': {'id', 'user_id', 'week_start', 'content'}}
        for table, columns in required.items():
            actual = {r[1] for r in c.execute(f'PRAGMA table_info({table})')}
            if not columns <= actual:
                raise ValueError('這不是有效的 LearnPilot 帳號與學習資料庫。')
        return {table: c.execute(f'SELECT count(*) FROM {table}').fetchone()[0] for table in required}


# 用 SQLite 線上備份 API 複製整個資料庫（來源以唯讀開啟）。
def copy_snapshot(source, destination):
    source, destination = Path(source).resolve(strict=True), Path(destination).resolve()
    if source == destination:
        raise ValueError('來源與目的地相同，不需還原。')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(source.as_uri() + '?mode=ro', uri=True) as src:
        with sqlite3.connect(destination, timeout=10) as dst:
            src.backup(dst)


def restore_database(source, destination):
    """經使用者同意後整份替換資料庫（不會合併帳號）。

    先檢查來源、備份目前資料庫，複製後清除所有登入 session 與重設密碼記錄，
    最後確認筆數與來源一致；回傳備份檔路徑（原本沒有資料庫則為 None）。
    """
    source, destination = Path(source).resolve(strict=True), Path(destination).resolve()
    counts = inspect_database(source)
    if not counts['users']:
        raise ValueError('選取的資料庫沒有帳號，請尋找原本使用的 learnpilot.db。')
    if source == destination:
        raise ValueError('這就是目前使用的資料庫，不需還原。')
    backup = None
    if destination.exists():
        inspect_database(destination)
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
        backup = destination.parent / 'backups' / f'learnpilot-before-restore-{stamp}.db'
        copy_snapshot(destination, backup)
        inspect_database(backup)
    copy_snapshot(source, destination)
    with sqlite3.connect(destination) as c:
        tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table in ('sessions', 'password_resets', 'reset_requests'):
            if table in tables:
                c.execute(f'DELETE FROM {table}')
    if inspect_database(destination) != counts:
        raise ValueError('還原後資料數量不符，請保留備份並停止使用。')
    return backup
