#!/bin/bash
# Gecelik veritabanı yedeği: sunucuda 14 gün, R2'de şifreli kopya 30 gün.
# Kurulum: /etc/cron.d/hitaba-backup. Kayıt: /var/log/hitaba-backup.log
# R2 kopyasını açmak (ENCRYPTION_KEY api.env'dedir; bu dosyanın sunucu dışında da saklanması gerekir):
#   ENCRYPTION_KEY=... openssl enc -d -aes-256-cbc -pbkdf2 -pass env:ENCRYPTION_KEY -in X.dump.enc -out X.dump
#   pg_restore --no-owner -d <veritabanı adresi> X.dump
set -euo pipefail
umask 077
DIR=/opt/hitaba-backups
NAME=hitaba-$(date -u +%Y%m%d-%H%M).dump
DC="docker compose -p hetzner -f /opt/hitaba/deploy/hetzner/docker-compose.yml"
mkdir -p "$DIR"

$DC exec -T db pg_dump -U hitaba -Fc --no-owner --no-acl hitaba < /dev/null > "$DIR/$NAME.tmp"
# Bozuk ya da boş yedek, sağlam yedeklerin yerini almasın.
TABLES=$($DC exec -T db pg_restore -l < "$DIR/$NAME.tmp" | grep -c "TABLE DATA")
[ "$TABLES" -ge 25 ] || { echo "$(date -u) HATA: yedekte yalnızca $TABLES tablo var"; exit 1; }
mv "$DIR/$NAME.tmp" "$DIR/$NAME"

# Şifre çözme anahtarı komut satırına yazılmaz, ortamdan okunur.
ENCRYPTION_KEY=$(grep -E '^ENCRYPTION_KEY=' /opt/hitaba-secrets/api.env | cut -d= -f2- | tr -d '"')
export ENCRYPTION_KEY
[ -n "$ENCRYPTION_KEY" ]
openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:ENCRYPTION_KEY -in "$DIR/$NAME" | $DC exec -T -e KEY="db-backups/$NAME.enc" api node -e '
const { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const e = process.env, Bucket = e.S3_BUCKET;
const s3 = new S3Client({ region: e.S3_REGION, endpoint: e.S3_ENDPOINT, credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY } });
(async () => {
  const parts = []; for await (const c of process.stdin) parts.push(c);
  const Body = Buffer.concat(parts);
  if (Body.length < 100000) throw new Error("backup too small: " + Body.length);
  await s3.send(new PutObjectCommand({ Bucket, Key: e.KEY, Body }));
  const list = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: "db-backups/" }));
  for (const o of list.Contents ?? []) if (Date.now() - o.LastModified.getTime() > 30 * 864e5) await s3.send(new DeleteObjectCommand({ Bucket, Key: o.Key }));
  console.log("R2", e.KEY, Body.length);
})().catch((x) => { console.error(String(x)); process.exit(1); });'

find "$DIR" -name 'hitaba-*.dump' -mtime +14 -delete
find "$DIR" -name '*.tmp' -mtime +1 -delete
echo "$(date -u) tamam: $NAME, $TABLES tablo"
