#!/bin/bash
BASE=http://localhost:3100
TOKEN=$(curl -s -X POST $BASE/api/auth/anon -H "Content-Type: application/json" -d '{"device_id":"test-ai-1"}' | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
echo "token: ${TOKEN:0:12}..."
# pega uma festa qualquer
PARTY=$(curl -s "$BASE/api/parties?lat=-15.79&lng=-47.88" -H "Authorization: Bearer $TOKEN" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)
echo "party: $PARTY"
if [ -z "$PARTY" ]; then echo "sem festa — criando uma"; PARTY=$(curl -s -X POST $BASE/api/checkin -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"lat":-15.79,"lng":-47.88,"type":"festinha"}' | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4); echo "nova: $PARTY"; fi
sleep 9
echo "--- prompt 1 ---"
curl -s -X POST $BASE/api/parties/$PARTY/ai-prompt -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
echo; sleep 9
echo "--- prompt 2 ---"
curl -s -X POST $BASE/api/parties/$PARTY/ai-prompt -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
echo
