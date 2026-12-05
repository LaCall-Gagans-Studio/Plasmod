# サブスクの枠（/api/oauth/usage）の取り出しと、取れないときに表示を止めないことの確認。通信はしない（fetch を差し替える）
import json, os, sys, tempfile, time, importlib.util
spec = importlib.util.spec_from_file_location("b", sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "plasmod_bridge.py")); b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
d = tempfile.mkdtemp()
b.HOME = d
now = time.time()

def reset():
    b._limits_cache.update(at=0.0, value=None)

# ログイン情報が無い → error だけ（落ちない）
reset()
assert b.claude_limits(now) == {"error": "Claude のログイン情報が読めない"}, b._limits_cache

os.makedirs(os.path.join(d, ".claude"))
cred = os.path.join(d, ".claude", ".credentials.json")
def write_cred(exp):
    with open(cred, "w") as f:
        json.dump({"claudeAiOauth": {"accessToken": "sk-ant-oat-ひみつ", "expiresAt": exp}}, f)

# 期限切れ
write_cred((now - 60) * 1000)
reset()
assert "期限が切れている" in b.claude_limits(now)["error"]

write_cred((now + 3600) * 1000)
sample = {
    "five_hour": {"utilization": 54.0, "resets_at": "2026-01-14T07:00:00.248722+00:00"},
    "seven_day": {"utilization": 31.0, "resets_at": "2026-01-19T03:00:00+00:00"},
    "seven_day_opus": {"utilization": 12.5, "resets_at": None},
    "seven_day_sonnet": None,
    "seven_day_oauth_apps": None,
    "iguana_necktie": None,
    "extra_usage": {"is_enabled": False, "monthly_limit": None, "used_credits": None, "utilization": None},
}
seen = []
def fetch(tok):
    seen.append(tok)
    return sample
reset()
v = b.claude_limits(now, fetch)
assert seen == ["sk-ant-oat-ひみつ"]
assert [w["key"] for w in v["windows"]] == ["five_hour", "seven_day", "seven_day_opus"], v
assert v["windows"][0]["percent"] == 54.0 and v["windows"][0]["label"] == "5時間"
assert abs(v["windows"][1]["resets_at"] - 1768791600) < 1, v["windows"][1]
assert v["windows"][2]["resets_at"] is None
assert v["extra"] is None
# トークンは返事に載せない
assert "ひみつ" not in json.dumps(v, ensure_ascii=False)

# 5分は使い回す（叩かない）
b.claude_limits(now + 60, fetch)
assert len(seen) == 1
# 5分過ぎたら聞き直す
b.claude_limits(now + 301, fetch)
assert len(seen) == 2

# 追加利用を有効にしているとき
sample["extra_usage"] = {"is_enabled": True, "monthly_limit": 50, "used_credits": 12.5, "utilization": 25.0}
assert b.parse_claude_limits(sample)["extra"] == {"used": 12.5, "limit": 50, "percent": 25.0}

# 通信の失敗（HTTP 429 など）は error にして、トークンを出さない
class E(Exception):
    code = 429
def boom(tok):
    raise E("Bearer " + tok)
reset()
v = b.claude_limits(now, boom)
assert v == {"error": "枠を取れなかった（429）"}, v
# 失敗は1分で聞き直す
b.claude_limits(now + 61, fetch)
assert "windows" in b._limits_cache["value"]

# 何も入っていない返事
reset()
assert b.claude_limits(now, lambda t: {"five_hour": None})["error"] == "枠の情報が返ってこなかった"
print("bridge claude-limits OK")
