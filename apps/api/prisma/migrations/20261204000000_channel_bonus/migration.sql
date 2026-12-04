-- Telegram kanalına abonelik bonusu: bir kez verilir.
ALTER TABLE "User" ADD COLUMN "channelBonusAt" TIMESTAMP(3);
