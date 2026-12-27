#!/usr/bin/env bash
# 運用レポートを SES で送る。本文は stdin、件名は第 1 引数、宛先は env REPORT_EMAIL。
# 使い方: REPORT_EMAIL=... bash scripts/send-ops-email.sh "件名" < body.txt
set -euo pipefail

SUBJECT="${1:?件名を第 1 引数で渡してください}"
: "${REPORT_EMAIL:?REPORT_EMAIL が未設定です}"

PAYLOAD=$(jq -Rs --arg subject "$SUBJECT" --arg to "$REPORT_EMAIL" '{
  Source: "noreply@ganbari-quest.com",
  Destination: { ToAddresses: [$to] },
  Message: {
    Subject: { Data: $subject, Charset: "UTF-8" },
    Body: { Text: { Data: ., Charset: "UTF-8" } }
  }
}')

aws ses send-email --region "${AWS_REGION:-us-east-1}" --cli-input-json "$PAYLOAD" \
  --query MessageId --output text
