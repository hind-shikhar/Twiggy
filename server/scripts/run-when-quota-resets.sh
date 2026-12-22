#!/usr/bin/env bash
# Wait for the Gemini daily quota to reset, then run the full 40-intent eval.
#
# The free tier resets at midnight Pacific. Polling with a trivial request proves nothing -- a
# 5-token call can return 200 while a real one is still refused -- so this probes with a
# request the size the agent actually sends.
set -u
cd "$(dirname "$0")/.."
KEY=$(grep '^GEMINI_API_KEY=' .env | cut -d= -f2- | tr -d '"')
MODEL=$(grep '^GEMINI_MODEL=' .env | cut -d= -f2- | tr -d '"')
BIG=$(python -I -c 'print("test "*600)')

echo "Waiting for $MODEL to answer a realistic request..."
for i in $(seq 1 90); do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 \
    -X POST "https://generativelanguage.googleapis.com/v1beta/models/$MODEL:generateContent?key=$KEY" \
    -H 'content-type: application/json' \
    -d "{\"contents\":[{\"role\":\"user\",\"parts\":[{\"text\":\"$BIG\"}]}],\"generationConfig\":{\"maxOutputTokens\":400}}")
  echo "  $(date -u +%H:%M)Z attempt $i: HTTP $CODE"
  if [ "$CODE" = "200" ]; then
    echo "Quota is back. Starting the full 40-intent run."
    npx tsx src/evals/run.ts --limit 40 --concurrency 1
    exit $?
  fi
  sleep 120
done
echo "Gave up waiting after 3 hours."
exit 1
