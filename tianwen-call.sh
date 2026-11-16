#!/usr/bin/env bash
# 天问 GCA 问答 —— 默认值已填好，直接跑：
#     bash tianwen-call.sh
# 想临时换某一项，在命令前加环境变量覆盖即可，不用改文件：
#     QUERY='另一个问题' bash tianwen-call.sh
#     换知识库：  KB_IDS='<另一个kb_id>' bash tianwen-call.sh
#     换智能体：  AGENT_ID='<另一个agent_id>' bash tianwen-call.sh
#     走智能体入口：MODE=agent bash tianwen-call.sh

# ══════════════════ 默认值（已填好，不用改）══════════════════
API_KEY="${API_KEY:-sk-U5BqvevqNzn04Lv_pbPKIiqI2NJT1nfJv23ygLwXeHUT_SNZ}"  # 租户 key（tenant 10028 chengboyu's Workspace）
KB_IDS="${KB_IDS:-8b2e81b9-bbf4-4c78-86f5-c425d578e847}"                  # 学分查询-模拟测试
AGENT_ID="${AGENT_ID:-cbd2b128-856d-4aa8-8c6e-2c1b26b15430}"              # 化工数字人智能体
QUERY="${QUERY:-2024级化学工程与工艺毕业需要多少学分？}"
MODE="${MODE:-gca}"                                                       # gca(默认，Bearer sk-) | agent(X-API-Key)
BASE="${BASE:-https://ai-kb.maas.com.cn/api/v1}"                          # 生产；dev=ai-kb-dev / pre=ai-kb-pre

# ══════════════════ 这些值从哪来（要换的时候看这里）══════════════════
# API_KEY   租户 API Key，sk- + 加密串（不是 JWT，别把 eyJ... 贴进来，也别加 Bearer）：
#             ① 已有天问 JWT：curl -s "$BASE/auth/me" -H "Authorization: Bearer <JWT>" | jq -r .data.tenant.api_key
#             ② 天问网页 F12 → /api/v1/auth/me 响应里的 data.tenant.api_key
#             ③ Owner 重置：POST "$BASE/tenants/<tenant_id>/api-key"
# KB_IDS    GET "$BASE/knowledge-bases" → data[].id（脚本第 0 步会自动列出）
# AGENT_ID  GET "$BASE/agents"          → data[].id（脚本第 0 步会自动列出）
# SESSION   ⚠ 不用填、也填不了：第 1 步 POST /sessions 时服务端生成 UUID 返回
# BASE      必须和 key 同环境，否则 401 invalid API key

# ══════════════════ 环境变量的留空行为 ══════════════════
# KB_IDS 传空串以外不用管；若显式 KB_IDS='' → 不带 knowledge_base_ids，检索范围交给 agent 决定
# AGENT_ID='' → 不带 agent_id / agent_enabled，走租户默认 RAG
# MODE=gca（默认）→ /knowledge-chat-gca/<sid> + Authorization: Bearer sk-...
# MODE=agent      → /agent-chat/<sid>        + X-API-Key: sk-...（可跑智能体工具循环）

set -euo pipefail
for c in curl jq; do command -v "$c" >/dev/null || { echo "缺少依赖: $c"; exit 1; }; done
[[ "$API_KEY" == sk-* ]] || { echo "API_KEY 必须以 sk- 开头（不能是 JWT / 不能带 Bearer）"; exit 1; }

echo "环境=$BASE  模式=$MODE  key=${API_KEY:0:8}...${API_KEY: -4}"

# ── 0) 预检：验 key，并列出可选的 kb_id / agent_id ──────────────────────────
echo; echo "== [0] 预检（把下面 id 填进 KB_IDS / AGENT_ID 即可）"
agents="$(curl -sS --max-time 20 "$BASE/agents" -H "X-API-Key: $API_KEY")"
if [[ "$(jq -r '.success // false' <<<"$agents")" != true ]]; then
  echo "   key 校验失败：$(jq -c . <<<"$agents" 2>/dev/null || echo "$agents")"; exit 1
fi
jq -r '[.data[]?|"   KB_IDS   = \(.id)  # \(.name)"]|.[]' \
  <<<"$(curl -sS --max-time 20 "$BASE/knowledge-bases" -H "X-API-Key: $API_KEY")"
jq -r '[.data[]?|"   AGENT_ID = \(.id)  # \(.name) [\(.config.agent_mode)]"]|.[]' <<<"$agents"

# ── 1) 建会话：session_id 从这里来 ──────────────────────────────────────────
echo; echo "== [1] 建会话 POST /sessions"
resp="$(curl -sS --max-time 20 -w $'\n%{http_code}' -X POST "$BASE/sessions" \
  -H "X-API-Key: $API_KEY" -H 'Content-Type: application/json' -d '{"title":"api call"}')"
code="${resp##*$'\n'}"; body="${resp%$'\n'*}"
SID="$(jq -r '.data.id // empty' <<<"$body")"
[[ "$code" == 201 && -n "$SID" ]] || { echo "   建会话失败 HTTP $code: $body"; exit 1; }
echo "   HTTP $code  session_id=$SID"

# ── 2) 问答（SSE 流）────────────────────────────────────────────────────────
if [[ "$MODE" == agent ]]; then
  url="$BASE/agent-chat/$SID"; auth=(-H "X-API-Key: $API_KEY")
else
  url="$BASE/knowledge-chat-gca/$SID"; auth=(-H "Authorization: Bearer $API_KEY")
fi
payload="$(jq -nc --arg q "$QUERY" --arg a "$AGENT_ID" --arg kb "$KB_IDS" '
  {query:$q, channel:"api"}
  + (if $a != "" then {agent_id:$a, agent_enabled:true} else {} end)
  + (if $kb != "" then {knowledge_base_ids:($kb|split(","))} else {} end)')"
echo; echo "== [2] 问答 POST ${url#"$BASE"}   body=$payload"
hdr="$(mktemp)"; sse="$(mktemp)"
curl -sS -N --max-time 240 -D "$hdr" -o "$sse" "$url" "${auth[@]}" \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' -d "$payload" || true
echo "   $(head -1 "$hdr" | tr -d '\r')  SSE字节=$(wc -c <"$sse" | tr -d ' ')"

# ── 3) 拼接增量片段，打印答案（delta 必须按序拼，覆盖会只剩最后一个字）─────
echo; echo "== [3] 答案"
if [[ "$MODE" == agent ]]; then
  jq -Rr 'sub("^data: *";"") | fromjson? | select(.response_type=="answer") | .content // empty' "$sse" | tr -d '\n'
else
  jq -Rr 'sub("^data: *";"") | fromjson? | select(.event=="agent_message") | .answer // empty' "$sse" | tr -d '\n'
fi
echo; echo; echo "（复用会话追问：把上面的 session_id 填进 URL 再发一次；原始 SSE: $sse）"
